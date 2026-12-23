import {
  APPLICATION_HEADERS,
  EMPTY_AUTOFILL_PROFILE,
  type ApplicationStatus,
  type AutofillProfile,
  type JobRecord,
  type PaymentStatus,
  type SheetMetadata,
  type SpreadsheetSummary,
} from '../types';

const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';

export class WorkspaceApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'WorkspaceApiError';
    this.status = status;
  }
}

async function apiFetch(url: string, token: string, init: RequestInit = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });

  if (!res.ok) {
    let message = `Google Workspace request failed (${res.status}).`;
    try {
      const body = await res.json();
      if (body?.error?.message) {
        message = body.error.message;
      }
    } catch {
      // ignore non-JSON error body
    }
    throw new WorkspaceApiError(message, res.status);
  }
  return res.json();
}

export function extractSpreadsheetIdFromInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match) return match[1];
  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) return trimmed;
  return null;
}

export function generateJobId(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `JV-${y}${m}${d}-${rand}`;
}

function escapeSheetTitleForRange(title: string): string {
  return `'${title.replace(/'/g, "''")}'`;
}

export async function listAppSpreadsheets(token: string): Promise<SpreadsheetSummary[]> {
  const query = encodeURIComponent(
    "mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false"
  );
  const fields = encodeURIComponent('files(id,name,modifiedTime,webViewLink)');
  const data = await apiFetch(
    `${DRIVE_API}?q=${query}&orderBy=modifiedTime%20desc&pageSize=20&fields=${fields}`,
    token
  );
  const files = Array.isArray(data.files) ? data.files : [];
  return files.map((file: any) => ({
    id: String(file.id),
    name: String(file.name || 'Untitled Spreadsheet'),
    url: String(file.webViewLink || `https://docs.google.com/spreadsheets/d/${file.id}/edit`),
    modifiedTime: file.modifiedTime ? String(file.modifiedTime) : undefined,
  }));
}

export async function fetchSheetMetadata(
  token: string,
  spreadsheetId: string
): Promise<SheetMetadata> {
  const fields = encodeURIComponent(
    'spreadsheetId,spreadsheetUrl,properties.title,sheets(properties(sheetId,title,index))'
  );
  const data = await apiFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}?fields=${fields}`, token);
  const sheets: Array<{ properties?: { sheetId?: number; title?: string; index?: number } }> =
    Array.isArray(data.sheets) ? data.sheets : [];

  if (!sheets.length) {
    throw new WorkspaceApiError('This spreadsheet has no worksheet tabs.', 400);
  }

  const appsSheet =
    sheets.find((s) => (s.properties?.title || '').toLowerCase() === 'applications') ||
    sheets.find((s) => (s.properties?.title || '').toLowerCase().includes('job')) ||
    sheets[0];

  const profileSheet = sheets.find((s) => {
    const t = (s.properties?.title || '').toLowerCase();
    return t === 'autofillprofile' || t === 'autofill' || t === 'profile';
  });

  return {
    spreadsheetId: String(data.spreadsheetId || spreadsheetId),
    title: String(data.properties?.title || 'JobVault Spreadsheet'),
    url: String(
      data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
    ),
    applicationsTabName: String(appsSheet.properties?.title || 'Applications'),
    applicationsTabId: Number(appsSheet.properties?.sheetId ?? 0),
    profileTabName: profileSheet ? String(profileSheet.properties?.title) : null,
    profileTabId: profileSheet ? Number(profileSheet.properties?.sheetId ?? 0) : null,
  };
}

export async function createVaultSpreadsheet(
  token: string,
  title = 'Personal Job Vault'
): Promise<SheetMetadata> {
  const payload = {
    properties: { title },
    sheets: [
      {
        properties: {
          title: 'Applications',
          index: 0,
          gridProperties: { frozenRowCount: 1, columnCount: APPLICATION_HEADERS.length },
        },
      },
      {
        properties: {
          title: 'AutofillProfile',
          index: 1,
          gridProperties: { frozenRowCount: 1, columnCount: 2 },
        },
      },
    ],
  };

  const created = await apiFetch(SHEETS_API, token, {
    method: 'POST',
    body: JSON.stringify(payload),
  });

  const spreadsheetId = String(created.spreadsheetId);
  const appsSheetId = Number(created.sheets?.[0]?.properties?.sheetId ?? 0);
  const profileSheetId = Number(created.sheets?.[1]?.properties?.sheetId ?? 1);

  // Initialize column headers and clean formatting
  await apiFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, token, {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: [
        {
          range: `'Applications'!A1:U1`,
          values: [[...APPLICATION_HEADERS]],
        },
        {
          range: `'AutofillProfile'!A1:B1`,
          values: [['Field', 'Value']],
        },
      ],
    }),
  });

  await apiFetch(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, token, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          repeatCell: {
            range: { sheetId: appsSheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.06, green: 0.46, blue: 0.43 },
                textFormat: {
                  foregroundColor: { red: 1, green: 1, blue: 1 },
                  bold: true,
                },
              },
            },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        },
        {
          repeatCell: {
            range: { sheetId: profileSheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: {
              userEnteredFormat: {
                backgroundColor: { red: 0.06, green: 0.46, blue: 0.43 },
                textFormat: {
                  foregroundColor: { red: 1, green: 1, blue: 1 },
                  bold: true,
                },
              },
            },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        },
        {
          setBasicFilter: {
            filter: {
              range: {
                sheetId: appsSheetId,
                startRowIndex: 0,
                startColumnIndex: 0,
                endColumnIndex: APPLICATION_HEADERS.length,
              },
            },
          },
        },
      ],
    }),
  });

  return {
    spreadsheetId,
    title,
    url: String(
      created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`
    ),
    applicationsTabName: 'Applications',
    applicationsTabId: appsSheetId,
    profileTabName: 'AutofillProfile',
    profileTabId: profileSheetId,
  };
}

export async function ensureVaultHeaders(token: string, meta: SheetMetadata): Promise<void> {
  const range = encodeURIComponent(`${escapeSheetTitleForRange(meta.applicationsTabName)}!A1:U1`);
  const data = await apiFetch(`${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}`, token);
  const firstRow: string[] = Array.isArray(data.values?.[0]) ? data.values[0] : [];
  if (firstRow.length < APPLICATION_HEADERS.length || !String(firstRow[0] || '').trim()) {
    await apiFetch(
      `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}?valueInputOption=RAW`,
      token,
      {
        method: 'PUT',
        body: JSON.stringify({ values: [[...APPLICATION_HEADERS]] }),
      }
    );
  }
}

export async function ensureProfileTab(token: string, meta: SheetMetadata): Promise<SheetMetadata> {
  if (meta.profileTabName) return meta;
  const res = await apiFetch(`${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`, token, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          addSheet: {
            properties: {
              title: 'AutofillProfile',
              gridProperties: { frozenRowCount: 1, columnCount: 2 },
            },
          },
        },
      ],
    }),
  });
  const newSheetId = Number(res.replies?.[0]?.addSheet?.properties?.sheetId ?? 1);
  const range = encodeURIComponent(`'AutofillProfile'!A1:B1`);
  await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}?valueInputOption=RAW`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [['Field', 'Value']] }),
    }
  );
  return {
    ...meta,
    profileTabName: 'AutofillProfile',
    profileTabId: newSheetId,
  };
}

function recordToRow(job: JobRecord): string[] {
  return [
    job.id,
    job.organization,
    job.postName,
    job.circularRef,
    job.grade,
    job.salary,
    job.vacancies,
    job.startDate,
    job.endDate,
    job.qualifications,
    job.ageLimit,
    job.applicationFee,
    job.applyUrl,
    job.status,
    job.paymentStatus,
    job.paymentRef,
    job.userId,
    job.password,
    job.notes,
    job.updatedAt,
    job.appliedAt,
  ];
}

function normalizeStatus(val: string): ApplicationStatus {
  const valid: ApplicationStatus[] = [
    'Studying',
    'Applied - Payment Pending',
    'Paid & Confirmed',
    'Admit Card Ready',
    'Exam Done',
    'Expired',
  ];
  return valid.includes(val as ApplicationStatus) ? (val as ApplicationStatus) : 'Studying';
}

function normalizePayment(val: string): PaymentStatus {
  if (val === 'Paid' || val === 'Pending' || val === 'Unpaid') return val;
  return 'Unpaid';
}

function rowToRecord(row: any[], rowNumber: number): JobRecord {
  const c = (i: number) => (row[i] !== undefined && row[i] !== null ? String(row[i]) : '');
  return {
    id: c(0) || `ROW-${rowNumber}`,
    rowNumber,
    organization: c(1),
    postName: c(2),
    circularRef: c(3),
    grade: c(4),
    salary: c(5),
    vacancies: c(6),
    startDate: c(7),
    endDate: c(8),
    qualifications: c(9),
    ageLimit: c(10),
    applicationFee: c(11),
    applyUrl: c(12),
    status: normalizeStatus(c(13)),
    paymentStatus: normalizePayment(c(14)),
    paymentRef: c(15),
    userId: c(16),
    password: c(17),
    notes: c(18),
    updatedAt: c(19),
    appliedAt: c(20),
  };
}

export async function fetchJobRecords(token: string, meta: SheetMetadata): Promise<JobRecord[]> {
  const range = encodeURIComponent(`${escapeSheetTitleForRange(meta.applicationsTabName)}!A2:U`);
  const data = await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}?valueRenderOption=FORMATTED_VALUE`,
    token
  );
  const rows: any[][] = Array.isArray(data.values) ? data.values : [];
  return rows
    .map((row, idx) => ({ row, rowNumber: idx + 2 }))
    .filter(({ row }) => row.some((cell) => String(cell || '').trim().length > 0))
    .map(({ row, rowNumber }) => rowToRecord(row, rowNumber));
}

export async function appendJobRecord(
  token: string,
  meta: SheetMetadata,
  job: JobRecord
): Promise<void> {
  await appendJobRecords(token, meta, [job]);
}

export async function appendJobRecords(
  token: string,
  meta: SheetMetadata,
  jobs: JobRecord[]
): Promise<void> {
  if (!jobs.length) return;
  await ensureVaultHeaders(token, meta);
  const range = encodeURIComponent(`${escapeSheetTitleForRange(meta.applicationsTabName)}!A:U`);
  await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
    token,
    {
      method: 'POST',
      body: JSON.stringify({ values: jobs.map((j) => recordToRow(j)) }),
    }
  );
}

export async function updateJobRecord(
  token: string,
  meta: SheetMetadata,
  job: JobRecord
): Promise<void> {
  if (!job.rowNumber || job.rowNumber < 2) {
    throw new WorkspaceApiError('Missing spreadsheet row number for this record.', 400);
  }
  const range = encodeURIComponent(
    `${escapeSheetTitleForRange(meta.applicationsTabName)}!A${job.rowNumber}:U${job.rowNumber}`
  );
  await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}?valueInputOption=RAW`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify({ values: [recordToRow(job)] }),
    }
  );
}

export async function deleteJobRecord(
  token: string,
  meta: SheetMetadata,
  rowNumber: number
): Promise<void> {
  if (!rowNumber || rowNumber < 2) {
    throw new WorkspaceApiError('Cannot delete header row.', 400);
  }
  await apiFetch(`${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}:batchUpdate`, token, {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          deleteDimension: {
            range: {
              sheetId: meta.applicationsTabId,
              dimension: 'ROWS',
              startIndex: rowNumber - 1,
              endIndex: rowNumber,
            },
          },
        },
      ],
    }),
  });
}

export async function fetchAutofillProfile(
  token: string,
  meta: SheetMetadata
): Promise<AutofillProfile> {
  if (!meta.profileTabName) return { ...EMPTY_AUTOFILL_PROFILE };
  const range = encodeURIComponent(`${escapeSheetTitleForRange(meta.profileTabName)}!A2:B100`);
  const data = await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(meta.spreadsheetId)}/values/${range}`,
    token
  );
  const rows: any[][] = Array.isArray(data.values) ? data.values : [];
  const profile: AutofillProfile = { ...EMPTY_AUTOFILL_PROFILE };
  for (const row of rows) {
    const key = String(row?.[0] || '').trim() as keyof AutofillProfile;
    const val = row?.[1] !== undefined && row?.[1] !== null ? String(row[1]) : '';
    if (key in profile) {
      profile[key] = val;
    }
  }
  return profile;
}

export async function saveAutofillProfile(
  token: string,
  meta: SheetMetadata,
  profile: AutofillProfile
): Promise<SheetMetadata> {
  const readyMeta = await ensureProfileTab(token, meta);
  const tabName = readyMeta.profileTabName || 'AutofillProfile';
  const rows = Object.entries(profile).map(([key, val]) => [key, String(val ?? '')]);
  const range = encodeURIComponent(`${escapeSheetTitleForRange(tabName)}!A2:B${rows.length + 1}`);
  await apiFetch(
    `${SHEETS_API}/${encodeURIComponent(readyMeta.spreadsheetId)}/values/${range}?valueInputOption=RAW`,
    token,
    {
      method: 'PUT',
      body: JSON.stringify({ values: rows }),
    }
  );
  return readyMeta;
}
