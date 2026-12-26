import { WorkspaceApiError } from './googleSheets';
import { KNOWN_NOTE_PREFIXES, formatPaymentInstructionForStorage } from './paymentMethods';
import type { ApplicantDocumentType } from '../types';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const ROOT_FOLDER_NAME = 'JobVault Documents';

export interface DriveUploadResult {
  fileId: string;
  fileName: string;
  fileUrl: string;
  folderId: string;
  folderName: string;
  folderUrl: string;
}

export interface ParsedDriveLink {
  label: string;
  url: string;
  kind: 'folder' | 'unpaid' | 'paid' | 'admit' | 'file';
}

function escapeDriveQueryValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

export function sanitizeDriveFolderName(title: string): string {
  const cleaned = title
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'Job Application';
}

export function sanitizeDriveFileName(name: string): string {
  const cleaned = name
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || 'document.pdf';
}

async function driveJsonFetch(
  url: string,
  token: string,
  init: RequestInit = {}
): Promise<any> {
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const res = await fetch(url, { ...init, headers });
  if (res.status === 401) {
    throw new WorkspaceApiError(
      'Your Google session expired. Please sign in again.',
      401
    );
  }
  if (!res.ok) {
    let message = `Google Drive request failed (${res.status}).`;
    try {
      const json = await res.json();
      if (json?.error?.message) message = json.error.message;
    } catch {
      // ignore parse errors
    }
    throw new WorkspaceApiError(message, res.status);
  }
  return res.json();
}

async function findOrCreateFolder(
  token: string,
  folderName: string,
  parentId?: string
): Promise<{ id: string; name: string; url: string }> {
  const escaped = escapeDriveQueryValue(folderName);
  const parentFilter = parentId ? ` and '${escapeDriveQueryValue(parentId)}' in parents` : '';
  const query = `mimeType = 'application/vnd.google-apps.folder' and name = '${escaped}' and trashed = false${parentFilter}`;

  const searchUrl =
    `${DRIVE_API}/files?q=${encodeURIComponent(query)}` +
    `&fields=${encodeURIComponent('files(id,name,webViewLink)')}&pageSize=5`;
  const existing = await driveJsonFetch(searchUrl, token);
  const first = Array.isArray(existing?.files) ? existing.files[0] : null;
  if (first?.id) {
    return {
      id: first.id,
      name: first.name || folderName,
      url: first.webViewLink || `https://drive.google.com/drive/folders/${first.id}`,
    };
  }

  const metadata: Record<string, any> = {
    name: folderName,
    mimeType: 'application/vnd.google-apps.folder',
  };
  if (parentId) {
    metadata.parents = [parentId];
  }

  const created = await driveJsonFetch(
    `${DRIVE_API}/files?fields=${encodeURIComponent('id,name,webViewLink')}`,
    token,
    {
      method: 'POST',
      body: JSON.stringify(metadata),
    }
  );

  return {
    id: created.id,
    name: created.name || folderName,
    url: created.webViewLink || `https://drive.google.com/drive/folders/${created.id}`,
  };
}

export async function uploadJobDocumentToDrive(
  token: string,
  jobTitle: string,
  file: File,
  desiredFileName: string,
  existingFolderUrl?: string
): Promise<DriveUploadResult> {
  // Reuse the job's saved folder (keeps every PDF of one job together); otherwise "Organization - Post" is used.
  const existingId = existingFolderUrl?.match(/\/folders\/([\w-]+)/)?.[1];
  let jobFolder: { id: string; name: string; url: string } | null = null;
  if (existingId) {
    try {
      const f = await driveJsonFetch(
        `${DRIVE_API}/files/${encodeURIComponent(existingId)}?fields=${encodeURIComponent('id,name,webViewLink,trashed')}`,
        token
      );
      if (f?.id && !f.trashed) {
        jobFolder = { id: f.id, name: f.name, url: f.webViewLink || `https://drive.google.com/drive/folders/${f.id}` };
      }
    } catch (err) {
      if (err instanceof WorkspaceApiError && err.status === 401) throw err;
    }
  }
  if (!jobFolder) {
    const rootFolder = await findOrCreateFolder(token, ROOT_FOLDER_NAME);
    jobFolder = await findOrCreateFolder(token, sanitizeDriveFolderName(jobTitle), rootFolder.id);
  }
  const safeFileName = sanitizeDriveFileName(desiredFileName);

  const metadata = {
    name: safeFileName,
    parents: [jobFolder.id],
  };

  const form = new FormData();
  form.append(
    'metadata',
    new Blob([JSON.stringify(metadata)], { type: 'application/json' })
  );
  form.append('file', file, safeFileName);

  const uploadUrl = `${DRIVE_UPLOAD_API}?uploadType=multipart&fields=${encodeURIComponent(
    'id,name,webViewLink,mimeType'
  )}`;

  const res = await fetch(uploadUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });

  if (res.status === 401) {
    throw new WorkspaceApiError(
      'Your Google session expired. Please sign in again.',
      401
    );
  }
  if (!res.ok) {
    let message = `Could not upload file to Google Drive (${res.status}).`;
    try {
      const json = await res.json();
      if (json?.error?.message) message = json.error.message;
    } catch {
      // ignore parse errors
    }
    throw new WorkspaceApiError(message, res.status);
  }

  const uploaded = await res.json();
  return {
    fileId: uploaded.id,
    fileName: uploaded.name || safeFileName,
    fileUrl: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`,
    folderId: jobFolder.id,
    folderName: jobFolder.name,
    folderUrl: jobFolder.url,
  };
}

function isSafeDriveUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === 'https:' &&
      (parsed.hostname === 'drive.google.com' || parsed.hostname.endsWith('.google.com'))
    );
  } catch {
    return false;
  }
}

export function parseDriveLinksFromNotes(notes: string): ParsedDriveLink[] {
  if (!notes) return [];
  const results: ParsedDriveLink[] = [];
  const seen = new Set<string>();

  const lines = notes.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    const urlMatch = line.match(/https:\/\/drive\.google\.com\/[^\s]+/i);
    if (!urlMatch) continue;
    const url = urlMatch[0].replace(/[),.;]+$/, '');
    if (!isSafeDriveUrl(url) || seen.has(url)) continue;
    seen.add(url);

    const lower = line.toLowerCase();
    if (lower.startsWith('drive folder:') || url.includes('/folders/')) {
      results.push({ label: 'Drive folder', url, kind: 'folder' });
    } else if (lower.startsWith('admit card:')) {
      results.push({ label: 'Admit Card', url, kind: 'admit' });
    } else if (lower.startsWith('applicant copy (paid):')) {
      results.push({ label: 'Paid Copy', url, kind: 'paid' });
    } else if (lower.startsWith('applicant copy (unpaid):')) {
      results.push({ label: 'Unpaid Copy', url, kind: 'unpaid' });
    } else {
      results.push({ label: 'Drive PDF', url, kind: 'file' });
    }
  }
  return results;
}

const KNOWN_NOTE_PREFIX_SET = new Set(KNOWN_NOTE_PREFIXES.map((p) => p.toLowerCase()));

function getKnownLinePrefix(line: string): string | null {
  const idx = line.indexOf(':');
  if (idx <= 0) return null;
  const candidate = line.slice(0, idx).trim().toLowerCase();
  return KNOWN_NOTE_PREFIX_SET.has(candidate) ? candidate : null;
}

export function mergeDriveNotes(
  existingNotes: string,
  updates: Array<{ prefix: string; value: string }>
): string {
  const existingLines = (existingNotes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const normalizedUpdates = updates
    .map((u) => {
      const prefix = u.prefix.trim();
      const rawValue = u.value.trim();
      const value =
        prefix.toLowerCase() === 'payment sms'
          ? formatPaymentInstructionForStorage(rawValue)
          : rawValue;
      return { prefix, value };
    })
    .filter((u) => u.prefix && u.value);

  const updatePrefixes = new Set(normalizedUpdates.map((u) => u.prefix.toLowerCase()));

  const kept: string[] = [];
  let skippingPaymentContinuation = false;

  for (const line of existingLines) {
    const matchedPrefix = getKnownLinePrefix(line);
    if (matchedPrefix) {
      if (updatePrefixes.has(matchedPrefix)) {
        skippingPaymentContinuation = matchedPrefix === 'payment sms';
        continue;
      }
      skippingPaymentContinuation = false;
      kept.push(line);
      continue;
    }

    if (skippingPaymentContinuation) {
      if (/^https:\/\/drive\.google\.com\//i.test(line)) {
        skippingPaymentContinuation = false;
        kept.push(line);
      }
      continue;
    }

    const lower = line.toLowerCase();
    let matchesCustom = false;
    for (const p of updatePrefixes) {
      if (lower.startsWith(`${p}:`)) {
        matchesCustom = true;
        break;
      }
    }
    if (!matchesCustom) kept.push(line);
  }

  const added = normalizedUpdates.map((u) => `${u.prefix}: ${u.value}`);
  return [...kept, ...added].join('\n');
}

export function stripDriveNotes(
  existingNotes: string,
  prefixesToRemove: string[]
): string {
  const removeSet = new Set(prefixesToRemove.map((p) => p.trim().toLowerCase()).filter(Boolean));
  if (!removeSet.size) return existingNotes;

  const lines = (existingNotes || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const kept: string[] = [];
  let skippingPaymentContinuation = false;

  for (const line of lines) {
    const matchedPrefix = getKnownLinePrefix(line);
    if (matchedPrefix) {
      if (removeSet.has(matchedPrefix)) {
        skippingPaymentContinuation = matchedPrefix === 'payment sms';
        continue;
      }
      skippingPaymentContinuation = false;
      kept.push(line);
      continue;
    }

    if (skippingPaymentContinuation) {
      if (/^https:\/\/drive\.google\.com\//i.test(line)) {
        skippingPaymentContinuation = false;
        kept.push(line);
      }
      continue;
    }

    const lower = line.toLowerCase();
    let matchesCustom = false;
    for (const p of removeSet) {
      if (lower.startsWith(`${p}:`)) {
        matchesCustom = true;
        break;
      }
    }
    if (!matchesCustom) kept.push(line);
  }

  return kept.join('\n');
}

export function extractDriveFileId(url: string): string | null {
  if (!url) return null;
  const pathMatch = url.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (pathMatch?.[1]) return pathMatch[1];
  try {
    const parsed = new URL(url);
    const idParam = parsed.searchParams.get('id');
    if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) return idParam;
  } catch {
    // ignore invalid URL
  }
  return null;
}

export function findStoredDocForType(
  notes: string,
  docType: ApplicantDocumentType
): ParsedDriveLink | null {
  const links = parseDriveLinksFromNotes(notes);
  if (docType === 'applicant_unpaid') {
    return links.find((l) => l.kind === 'unpaid') || null;
  }
  if (docType === 'applicant_paid') {
    return links.find((l) => l.kind === 'paid') || null;
  }
  if (docType === 'admit_card') {
    return links.find((l) => l.kind === 'admit') || null;
  }
  return null;
}

export async function trashDriveFile(token: string, fileId: string): Promise<boolean> {
  if (!fileId) return false;
  try {
    const res = await fetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ trashed: true }),
    });
    if (res.ok || res.status === 404) return true;
    return false;
  } catch {
    return false;
  }
}
