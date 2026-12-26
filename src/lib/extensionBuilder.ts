import JSZip from 'jszip';
import { APPLICATION_HEADERS, type AutofillProfile, type SheetMetadata } from '../types';
import { AI_PROVIDERS } from './aiSettings';

export interface ExtensionBuildOptions {
  apiBaseUrl: string;
  sheetMeta: SheetMetadata | null;
  profile: AutofillProfile;
  lockToMySheet?: boolean;
  chromeExtensionClientId?: string;
}

async function generatePngIcon(size: number): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not initialize icon canvas.');
  }

  const r = Math.round(size * 0.24);
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#0f766e');
  grad.addColorStop(1, '#0d9488');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.moveTo(r, 0);
  ctx.lineTo(size - r, 0);
  ctx.quadraticCurveTo(size, 0, size, r);
  ctx.lineTo(size, size - r);
  ctx.quadraticCurveTo(size, size, size - r, size);
  ctx.lineTo(r, size);
  ctx.quadraticCurveTo(0, size, 0, size - r);
  ctx.lineTo(0, r);
  ctx.quadraticCurveTo(0, 0, r, 0);
  ctx.closePath();
  ctx.fill();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.5, size * 0.08);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  const padX = size * 0.26;
  const topY = size * 0.24;
  const boxW = size * 0.48;
  const boxH = size * 0.52;
  ctx.strokeRect(padX, topY, boxW, boxH);

  ctx.beginPath();
  ctx.moveTo(padX + boxW * 0.22, topY + boxH * 0.34);
  ctx.lineTo(padX + boxW * 0.78, topY + boxH * 0.34);
  ctx.moveTo(padX + boxW * 0.22, topY + boxH * 0.58);
  ctx.lineTo(padX + boxW * 0.62, topY + boxH * 0.58);
  ctx.stroke();

  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('Failed to generate extension icon PNG.'));
    }, 'image/png');
  });
}

function buildManifest(options: ExtensionBuildOptions) {
  const cleanOrigin = options.apiBaseUrl.replace(/\/+$/, '');
  const dedicatedExtClientId = (options.chromeExtensionClientId || '').trim();
  const manifest: Record<string, any> = {
    manifest_version: 3,
    name: 'JobVault — Personal Job Tracker',
    version: '1.9.2',
    description:
      'Personal job vault mini-app: sign in with Google to auto-create your own Sheet, 2-stage background circular extraction, quick Applicant Copy / Admit Card Drive upload with auto stage upgrade, autofill portals, admit-card keys, and 72-hour unpaid payment alerts.',
    permissions: [
      'activeTab',
      'scripting',
      'storage',
      'identity',
      'tabs',
      'alarms',
      'notifications',
    ],
    host_permissions: [
      `${cleanOrigin}/*`,
      'https://sheets.googleapis.com/*',
      'https://www.googleapis.com/*',
      'https://oauth2.googleapis.com/*',
    ],
    externally_connectable: {
      matches: [`${cleanOrigin}/*`],
    },
    action: {
      default_popup: 'popup.html',
      default_title: 'JobVault',
      default_icon: {
        '16': 'icons/icon16.png',
        '48': 'icons/icon48.png',
        '128': 'icons/icon128.png',
      },
    },
    icons: {
      '16': 'icons/icon16.png',
      '48': 'icons/icon48.png',
      '128': 'icons/icon128.png',
    },
    background: {
      service_worker: 'background.js',
    },
    content_scripts: [
      {
        matches: ['http://*/*', 'https://*/*'],
        js: ['content.js'],
        run_at: 'document_idle',
      },
    ],
  };

  if (dedicatedExtClientId) {
    manifest.oauth2 = {
      client_id: dedicatedExtClientId,
      scopes: [
        'https://www.googleapis.com/auth/spreadsheets',
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/userinfo.email',
      ],
    };
  }

  return manifest;
}

function buildPopupHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>JobVault</title>
    <link rel="stylesheet" href="popup.css" />
  </head>
  <body>
    <!-- Compact Modern Header -->
    <header class="topbar">
      <div class="brand-lockup">
        <div class="logo-mark" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
            <rect x="4" y="3" width="16" height="18" rx="3"></rect>
            <line x1="8" y1="9" x2="16" y2="9"></line>
            <line x1="8" y1="14" x2="13" y2="14"></line>
          </svg>
        </div>
        <div class="brand-text">
          <div class="brand">JobVault</div>
          <div id="accountLabel" class="brand-sub">Personal Job Tracker</div>
        </div>
      </div>

      <div id="headerActions" class="icon-actions hidden">
        <button id="checkAlertsTopBtn" class="icon-btn" type="button" title="Check payment & deadline alerts" aria-label="Check alerts">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path>
            <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path>
          </svg>
          <span id="bellBadge" class="bell-badge hidden">0</span>
        </button>
        <button id="openSheetBtn" class="icon-btn" type="button" title="Open Google Sheet" aria-label="Open Google Sheet">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
            <polyline points="14 2 14 8 20 8"></polyline>
            <line x1="8" y1="13" x2="16" y2="13"></line>
            <line x1="8" y1="17" x2="16" y2="17"></line>
          </svg>
        </button>
        <button id="signOutBtn" class="icon-btn" type="button" title="Sign out" aria-label="Sign out">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"></path>
            <polyline points="16 17 21 12 16 7"></polyline>
            <line x1="21" y1="12" x2="9" y2="12"></line>
          </svg>
        </button>
      </div>
    </header>

    <!-- Sleek Login Gate -->
    <section id="authGate" class="auth-gate">
      <div class="gate-hero">
        <h1>Welcome to JobVault</h1>
        <p class="gate-copy">
          Sign in with Google to auto-create your private spreadsheet, autofill
          portals, and receive repeating 72-hour unpaid payment reminders.
        </p>
      </div>

      <button id="gateSignInBtn" class="gsi-btn full" type="button">
        <svg class="gsi-svg" viewBox="0 0 48 48" aria-hidden="true">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
        </svg>
        <span>Sign in with Google</span>
      </button>
      <p id="gateStatus" class="status-note hidden"></p>

      <div class="feature-list">
        <div class="feature-row">
          <div class="feature-ico">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg>
          </div>
          <span>Auto-creates a personal Google Sheet in your Drive</span>
        </div>
        <div class="feature-row">
          <div class="feature-ico">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"></path><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"></path></svg>
          </div>
          <span>Repeats alerts before 72h unpaid payment expiry</span>
        </div>
        <div class="feature-row">
          <div class="feature-ico">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"></rect><path d="M7 11V7a5 5 0 0 1 10 0v4"></path></svg>
          </div>
          <span>Saves User ID &amp; password for admit card downloads</span>
        </div>
      </div>
    </section>

    <!-- Authenticated Mini-App Workspace -->
    <div id="appShell" class="hidden">
      <!-- Live 3-Stat Strip -->
      <div class="stats-strip">
        <div class="stat-cell">
          <div id="statTotal" class="stat-val">0</div>
          <div class="stat-lbl">Saved</div>
        </div>
        <div class="stat-cell">
          <div id="statUnpaid" class="stat-val warn">0</div>
          <div class="stat-lbl">Unpaid 72h</div>
        </div>
        <div class="stat-cell">
          <div id="statKeys" class="stat-val accent">0</div>
          <div class="stat-lbl">Keys stored</div>
        </div>
      </div>

      <div id="alertBanner" class="alert-banner hidden"></div>

      <!-- Segmented Pill Tabs with Icons -->
      <div class="tabs-wrap">
        <nav class="tabs" role="tablist">
          <button class="tab active" data-tab="scan" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
            <span>Scan</span>
          </button>
          <button class="tab" data-tab="fill" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 1 1 3 3L7 19l-4 1 1-4Z"></path></svg>
            <span>Autofill</span>
          </button>
          <button class="tab" data-tab="keys" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="5.5"></circle><path d="m21 2-9.6 9.6"></path><path d="m15.5 7.5 3 3L22 7l-3-3"></path></svg>
            <span>Keys</span>
          </button>
          <button class="tab" data-tab="settings" type="button">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.604.852.997 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"></path></svg>
            <span>Settings</span>
          </button>
        </nav>
      </div>

      <!-- SCAN PANEL -->
      <main id="panel-scan" class="panel active">
        <div class="card">
          <label class="field-label" for="pdfUrlInput">Circular PDF link</label>
          <div class="url-row">
            <div class="input-with-icon">
              <svg class="field-ico" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>
              <input id="pdfUrlInput" type="url" placeholder="Paste circular PDF URL..." />
            </div>
            <button id="useTabUrlBtn" class="btn-soft" type="button">Use Tab</button>
          </div>

          <div id="urlHint" class="field-hint hidden"></div>

          <div class="divider-or"><span>or upload file</span></div>

          <input id="pdfFileInput" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" class="hidden-file" />
          <label id="dropzone" for="pdfFileInput" class="dropzone">
            <div class="drop-ico" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="17 8 12 3 7 8"></polyline><line x1="12" y1="3" x2="12" y2="15"></line></svg>
            </div>
            <div id="dropTitle" class="drop-title">Click to upload PDF or image</div>
            <div id="dropSub" class="drop-sub">English or Bangla circular · Max 14 MB</div>
          </label>
          <button id="clearFileBtn" class="link-clear hidden" type="button">Remove selected file</button>

          <div id="sourcePill" class="source-pill hidden"></div>

          <div class="extract-actions mt">
            <button id="extractBtn" class="btn-primary full" type="button">
              <span>Extract Circular Details</span>
            </button>
            <button id="cancelExtractBtn" class="btn-danger-soft hidden" type="button">Cancel</button>
          </div>

          <div id="scanFeedback" class="feedback hidden">
            <p id="scanMsg" class="feedback-text"></p>
            <div id="scanErrorActions" class="feedback-actions hidden">
              <button id="openInWebExtractBtn" class="btn-amber full hidden" type="button">Open in JobVault Web App to Extract</button>
              <button id="openAiFromScanBtn" class="btn-amber full hidden" type="button">Open AI settings</button>
            </div>
          </div>
        </div>

        <div id="extractedBox" class="card mt hidden">
          <div class="card-head">
            <span id="extractedBoxTitle" class="card-title">Review extracted fields</span>
            <button id="clearExtractBtn" class="text-btn" type="button">Clear extracted</button>
          </div>

          <div id="postListSection" class="post-list-section hidden">
            <div class="post-list-head">
              <span id="postListSummary" class="post-list-summary">0 positions found</span>
              <div class="post-list-controls">
                <button id="selectUnsavedPostsBtn" class="mini-link-btn" type="button">Unsaved</button>
                <button id="selectAllPostsBtn" class="mini-link-btn" type="button">All</button>
                <button id="clearPostSelBtn" class="mini-link-btn" type="button">None</button>
              </div>
            </div>
            <div id="postList" class="post-list"></div>
            <button id="batchSaveBtn" class="btn-primary full mt-sm hidden" type="button">Save selected to Sheet</button>
          </div>

          <div id="editingBanner" class="editing-banner hidden"></div>

          <div class="kv-grid">
            <label>Organization <input id="extOrg" type="text" /></label>
            <label>Post Name <input id="extPost" type="text" /></label>
            <div class="two-col">
              <label>Circular Ref <input id="extRef" type="text" placeholder="Memo / ref no." /></label>
              <label>Age Limit <input id="extAge" type="text" placeholder="e.g. 18-32 years" /></label>
            </div>
            <div class="two-col">
              <label>Grade <input id="extGrade" type="text" /></label>
              <label>Vacancies <input id="extVacancies" type="text" placeholder="e.g. 165" /></label>
            </div>
            <div class="two-col">
              <label>Salary <input id="extSalary" type="text" /></label>
              <label>Application Fee <input id="extFee" type="text" /></label>
            </div>
            <div class="two-col">
              <label>Start (BST) <input id="extStart" type="text" placeholder="YYYY-MM-DD HH:mm" /></label>
              <label><span id="extEndLabel">Deadline (BST)</span> <input id="extEnd" type="text" placeholder="YYYY-MM-DD HH:mm" /></label>
            </div>
            <div id="extEndHint" class="field-hint error hidden"></div>
            <label>Qualifications <textarea id="extQual" rows="2"></textarea></label>
            <label>Exam / Admit notes <textarea id="extNotes" rows="2" placeholder="Fee deadline, SMS format, admit card info"></textarea></label>
            <label>Apply URL <input id="extUrl" type="url" /></label>
            <label>Initial Status
              <select id="extStatus">
                <option value="Studying">Studying</option>
                <option value="Past Deadline - Needs Setup">Past Deadline - Needs Setup</option>
                <option value="Applied - Payment Pending">Applied - Payment Pending</option>
                <option value="Paid & Confirmed">Paid &amp; Confirmed</option>
                <option value="Expired">Expired</option>
              </select>
            </label>
          </div>
          <button id="saveJobBtn" class="btn-primary full mt" type="button">Save this post to Google Sheet</button>
        </div>

        <button id="quickManualBtn" class="btn-ghost full mt-sm" type="button">+ Add job details manually</button>
      </main>

      <!-- AUTOFILL PANEL -->
      <main id="panel-fill" class="panel">
        <div class="card">
          <div class="card-head">
            <span class="card-title">Portal autofill</span>
            <button id="syncProfileBtn" class="text-btn" type="button">Sync</button>
          </div>
          <p class="helper">
            Fills matching name, parent, DOB, NID, phone, address, and academic
            fields on the active tab. Never auto-submits forms.
          </p>
          <div id="profilePreview" class="profile-grid"></div>
          <button id="fillNowBtn" class="btn-primary full mt" type="button">Fill This Application Form</button>
          <div id="fillFeedback" class="feedback hidden">
            <p id="fillMsg" class="feedback-text"></p>
          </div>
        </div>
      </main>

      <!-- KEYS PANEL -->
      <main id="panel-keys" class="panel">
        <div class="card">
          <div class="card-head">
            <span class="card-title">Upload Applicant Copy / Admit Card</span>
            <button id="clearDocBtn" class="text-btn hidden" type="button">Clear</button>
          </div>
          <p class="helper">
            Save [UNPAID]/[PAID] Applicant Copy or Admit Card to your Google Drive folder and auto-upgrade the job stage &amp; 72h timer.
          </p>

          <input id="docFileInput" type="file" accept="application/pdf,image/png,image/jpeg,image/webp" class="hidden-file" />
          <label id="docDropzone" for="docFileInput" class="dropzone mini-dropzone mt-sm">
            <div class="drop-title" id="docDropTitle">Choose Applicant Copy or Admit Card</div>
            <div class="drop-sub" id="docDropSub">Auto-reads User ID, apply time &amp; stage · Max 14 MB</div>
          </label>

          <div id="docReviewBox" class="doc-review hidden mt-sm">
            <div class="doc-head-row">
              <span id="docTypeBadge" class="doc-badge">Document</span>
              <span id="docMatchHint" class="doc-match-hint"></span>
            </div>
            <div class="kv-grid">
              <label>Match to job application
                <select id="docJobSelect">
                  <option value="">Select a job application...</option>
                </select>
              </label>
              <div class="two-col">
                <label>Next Status
                  <select id="docNextStatus">
                    <option value="Studying">Studying</option>
                    <option value="Past Deadline - Needs Setup">Past Deadline - Needs Setup</option>
                    <option value="Applied - Payment Pending">Applied - Payment Pending</option>
                    <option value="Paid & Confirmed">Paid &amp; Confirmed</option>
                    <option value="Admit Card Ready">Admit Card Ready</option>
                    <option value="Exam Done">Exam Done</option>
                  </select>
                </label>
                <label>Payment
                  <select id="docNextPayment">
                    <option value="Unpaid">Unpaid</option>
                    <option value="Pending">Pending</option>
                    <option value="Paid">Paid</option>
                  </select>
                </label>
              </div>
              <div class="two-col">
                <label>User ID <input id="docUserId" type="text" placeholder="e.g. ZKGW2VDL" /></label>
                <label>Applied At <input id="docAppliedAt" type="text" placeholder="ISO / BST time" /></label>
              </div>
              <div id="docPasswordWrap" class="hidden">
                <label><span id="docPasswordLabel">Password / Key * (required for Paid)</span>
                  <input id="docPassword" type="text" placeholder="Enter password received after payment" />
                </label>
                <div id="docPasswordHint" class="field-hint error hidden"></div>
              </div>
            </div>
            <div id="docStoredBox" class="doc-stored hidden mt-sm"></div>
            <div id="docValidationBox" class="doc-val-box hidden mt-sm">
              <ul id="docValidationList" class="doc-val-list"></ul>
              <div id="docActionRow" class="doc-action-row hidden"></div>
              <label id="docOverrideWrap" class="checkbox-row doc-override hidden">
                <input id="docOverrideCheck" type="checkbox" />
                <span id="docOverrideLabel">I verified these details against the Ledger and want to save anyway.</span>
              </label>
            </div>
            <div id="docPathPreview" class="doc-path"></div>
            <button id="saveDocBtn" class="btn-primary full mt-sm" type="button">Save to Drive &amp; Update Job</button>
          </div>

          <div id="docFeedback" class="feedback hidden">
            <p id="docMsg" class="feedback-text"></p>
            <button id="openDocDriveBtn" class="btn-soft full mt-sm hidden" type="button">Open Saved File in Google Drive</button>
          </div>
        </div>

        <div class="card mt">
          <div class="card-head">
            <span class="card-title">Payment &amp; admit-card keys</span>
            <button id="loadJobsBtn" class="text-btn" type="button">Refresh</button>
          </div>
          <label class="field-label mt-sm" for="jobSelect">Select application</label>
          <select id="jobSelect">
            <option value="">Loading applications...</option>
          </select>

          <div id="keyForm" class="hidden mt">
            <div id="keyTimerBox" class="timer-box hidden"></div>
            <div class="two-col">
              <label>Status
                <select id="keyStatus">
                  <option value="Studying">Studying</option>
                  <option value="Past Deadline - Needs Setup">Past Deadline - Needs Setup</option>
                  <option value="Applied - Payment Pending">Applied - Payment Pending</option>
                  <option value="Paid & Confirmed">Paid &amp; Confirmed</option>
                  <option value="Admit Card Ready">Admit Card Ready</option>
                  <option value="Exam Done">Exam Done</option>
                  <option value="Expired">Expired</option>
                </select>
              </label>
              <label>Payment
                <select id="keyPayment">
                  <option value="Unpaid">Unpaid</option>
                  <option value="Pending">Pending</option>
                  <option value="Paid">Paid</option>
                </select>
              </label>
            </div>
            <label class="field-label mt-sm" for="keyTxId">Payment Ref / TxID</label>
            <input id="keyTxId" type="text" placeholder="Optional reference number" />
            <div class="two-col mt-sm">
              <label>User ID <input id="keyUserId" type="text" placeholder="Admit login ID" /></label>
              <label><span id="keyPasswordLabel">Password / Key</span> <input id="keyPassword" type="text" placeholder="Issued only after payment" /></label>
            </div>
            <div id="keyPasswordHint" class="field-hint hidden"></div>
            <div id="keyRollbackBox" class="doc-val-box err hidden mt-sm">
              <strong id="keyRollbackTitle" style="display:block;margin-bottom:4px;">Backward Rollback Detected</strong>
              <ul id="keyRollbackList" class="doc-val-list"></ul>
              <button id="keyRollbackCancelBtn" class="doc-mini-btn mt-sm" type="button">Cancel rollback (keep current status)</button>
              <label class="checkbox-row mt-sm" style="align-items:flex-start;">
                <input id="keyRollbackAck" type="checkbox" />
                <span>I understand affected Google Drive PDF(s) will be moved to Trash and saved credentials/timer will be cleared.</span>
              </label>
              <label class="field-label mt-sm" for="keyRollbackWord">Type ROLLBACK to unlock</label>
              <input id="keyRollbackWord" type="text" placeholder="Type ROLLBACK" />
            </div>
            <button id="updateKeyBtn" class="btn-primary full mt" type="button">Save Payment &amp; Credentials</button>
          </div>

          <div id="keysFeedback" class="feedback hidden">
            <p id="keysMsg" class="feedback-text"></p>
          </div>
        </div>
      </main>

      <!-- SETTINGS PANEL -->
      <main id="panel-settings" class="panel">
        <div id="aiCard" class="card">
          <div class="card-head">
            <span class="card-title">AI for extraction</span>
            <span id="aiStatusTag" class="ai-tag">Not set</span>
          </div>
          <p class="helper">Reads circular PDFs and Applicant Copies with your own key. Stored only in this browser.</p>
          <div class="two-col mt-sm">
            <label>Provider
              <select id="aiProvider">
                <option value="gemini">Google Gemini</option>
                <option value="groq">Groq</option>
              </select>
            </label>
            <label>Model
              <select id="aiModel"></select>
            </label>
          </div>
          <label id="aiCustomModelWrap" class="field-label mt-sm hidden">Custom model ID
            <input id="aiCustomModel" type="text" class="mono" placeholder="Type any model ID" />
          </label>
          <div class="card-head mt-sm">
            <label class="field-label" for="aiKey" id="aiKeyLabel">API key</label>
            <button id="aiKeyLink" class="text-btn" type="button">Get a key</button>
          </div>
          <div class="url-row">
            <input id="aiKey" type="password" class="mono" autocomplete="off" placeholder="Paste your API key" />
            <button id="aiKeyToggle" class="btn-soft" type="button">Show</button>
          </div>
          <p id="aiNote" class="field-hint muted"></p>
          <button id="saveAiBtn" class="btn-primary full mt" type="button">Save AI settings</button>
          <div id="aiFeedback" class="feedback hidden">
            <p id="aiMsg" class="feedback-text"></p>
          </div>
        </div>

        <div class="card mt">
          <div class="card-head">
            <span class="card-title">72-hour payment reminders</span>
          </div>
          <label class="checkbox-row mt-sm">
            <input id="cfgAlertsEnabled" type="checkbox" checked />
            <span>Send repeating Chrome alerts for unpaid 72h jobs &amp; closing dates</span>
          </label>
          <label class="field-label mt-sm" for="cfgCheckInterval">Check interval</label>
          <select id="cfgCheckInterval">
            <option value="15">Every 15 minutes (strict)</option>
            <option value="30">Every 30 minutes (recommended)</option>
            <option value="60">Every 1 hour</option>
            <option value="180">Every 3 hours</option>
          </select>
          <div class="two-col mt-sm">
            <button id="testNotifyBtn" class="btn-soft" type="button">Test Alert</button>
            <button id="runAlertScanBtn" class="btn-soft" type="button">Check Now</button>
          </div>
        </div>

        <div class="card mt">
          <div class="card-head">
            <span class="card-title">Google Sheet &amp; server</span>
          </div>
          <label class="field-label mt-sm" for="cfgSheetId">Spreadsheet ID</label>
          <input id="cfgSheetId" type="text" class="mono" />
          <div class="two-col mt-sm">
            <label>Applications Tab <input id="cfgAppsTab" type="text" /></label>
            <label>Profile Tab <input id="cfgProfileTab" type="text" /></label>
          </div>
          <label class="field-label mt-sm" for="cfgApiUrl">Extraction Server URL</label>
          <input id="cfgApiUrl" type="url" class="mono" />
          <div class="two-col mt">
            <button id="createFreshSheetBtn" class="btn-soft" type="button">New Sheet</button>
            <button id="saveCfgBtn" class="btn-primary" type="button">Save Settings</button>
          </div>
        </div>

        <div id="cfgFeedback" class="feedback hidden mt-sm">
          <p id="cfgMsg" class="feedback-text"></p>
        </div>

        <div class="meta-footer mt">
          <span class="mono">ID: <span id="extIdText"></span></span>
          <button id="openWebBtn" class="text-btn" type="button">Open Web App</button>
        </div>
      </main>
    </div>

    <script src="popup.js"></script>
  </body>
</html>
`;
}

function buildPopupCss(): string {
  return `* { box-sizing: border-box; }
:root {
  --teal: #0f766e;
  --teal-hover: #115e59;
  --teal-soft: #f0fdfa;
  --ink: #0f172a;
  --muted: #64748b;
  --border: #e2e8f0;
  --bg: #f8fafc;
  --surface: #ffffff;
}
body {
  margin: 0;
  width: 404px;
  max-height: 600px;
  overflow-y: auto;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  color: var(--ink);
  background: var(--bg);
  -webkit-font-smoothing: antialiased;
}
.topbar {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.brand-lockup { display: flex; align-items: center; gap: 10px; min-width: 0; }
.logo-mark {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border-radius: 8px;
  background: linear-gradient(135deg, #0f766e 0%, #0d9488 100%);
  color: #ffffff;
  flex-shrink: 0;
}
.brand-text { min-width: 0; }
.brand { font-weight: 700; font-size: 14px; letter-spacing: -0.02em; color: var(--ink); line-height: 1.15; }
.brand-sub { font-size: 11px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 215px; line-height: 1.3; }
.icon-actions { display: flex; align-items: center; gap: 4px; flex-shrink: 0; }
.icon-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: #475569;
  cursor: pointer;
  transition: background-color 140ms ease, color 140ms ease;
}
.icon-btn:hover { background: #f1f5f9; color: var(--ink); }
.bell-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  min-width: 14px;
  height: 14px;
  padding: 0 3px;
  border-radius: 999px;
  background: #b91c1c;
  color: #ffffff;
  font-size: 9px;
  font-weight: 700;
  line-height: 14px;
  text-align: center;
}
.text-btn {
  background: none;
  border: none;
  color: var(--teal);
  font-weight: 600;
  font-size: 12px;
  cursor: pointer;
  padding: 2px 4px;
  white-space: nowrap;
}
.text-btn:hover { text-decoration: underline; }

/* Login Gate */
.auth-gate { padding: 24px 18px 20px; background: var(--surface); }
.gate-hero h1 { margin: 0; font-size: 19px; font-weight: 700; letter-spacing: -0.02em; color: var(--ink); }
.gate-copy { margin: 7px 0 18px; font-size: 12.5px; line-height: 1.55; color: #475569; }
.gsi-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
  height: 42px;
  background: #ffffff;
  color: var(--ink);
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  padding: 0 16px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.05);
  transition: background-color 140ms ease, border-color 140ms ease;
}
.gsi-btn:hover:not(:disabled) { background: #f8fafc; border-color: #94a3b8; }
.gsi-btn:disabled { opacity: 0.6; cursor: not-allowed; }
.gsi-svg { width: 18px; height: 18px; flex-shrink: 0; }
.status-note {
  margin: 10px 0 0;
  padding: 8px 10px;
  border-radius: 7px;
  background: var(--teal-soft);
  border: 1px solid #99f6e4;
  color: #115e59;
  font-size: 11.5px;
  line-height: 1.4;
}
.status-note.error { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
.feature-list { margin-top: 18px; padding-top: 16px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
.feature-row { display: flex; align-items: center; gap: 10px; font-size: 12px; color: #334155; }
.feature-ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--teal-soft);
  color: var(--teal);
  flex-shrink: 0;
}

/* Stats Strip */
.stats-strip {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  background: var(--surface);
  border-bottom: 1px solid var(--border);
}
.stat-cell { padding: 9px 10px; text-align: center; }
.stat-cell + .stat-cell { border-left: 1px solid var(--border); }
.stat-val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 16px; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; line-height: 1.2; }
.stat-val.warn { color: #b45309; }
.stat-val.accent { color: var(--teal); }
.stat-lbl { font-size: 10.5px; color: var(--muted); margin-top: 1px; }

/* Alert Banner */
.alert-banner {
  background: #fef2f2;
  border-bottom: 1px solid #fecaca;
  padding: 8px 14px;
  font-size: 11.5px;
  color: #991b1b;
  line-height: 1.4;
}
.alert-banner.warning { background: #fffbeb; border-bottom-color: #fde68a; color: #92400e; }

/* Segmented Tabs */
.tabs-wrap { padding: 10px 14px 2px; background: var(--bg); }
.tabs {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 3px;
  padding: 3px;
  border-radius: 9px;
  background: #e2e8f0;
}
.tab {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  background: transparent;
  border: none;
  border-radius: 7px;
  padding: 7px 4px;
  font-size: 11.5px;
  font-weight: 500;
  color: #475569;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;
}
.tab:hover { color: var(--ink); }
.tab.active {
  background: var(--surface);
  color: var(--teal);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
}

/* Panels & Cards */
.panel { display: none; padding: 10px 14px 14px; }
.panel.active { display: block; }
.card {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 13px;
}
.card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 6px; }
.card-title { font-size: 12.5px; font-weight: 700; color: var(--ink); }
.field-label { display: block; font-size: 11px; font-weight: 600; color: #475569; margin-bottom: 5px; }

.url-row { display: flex; gap: 7px; align-items: center; }
.input-with-icon { position: relative; flex: 1; min-width: 0; }
.field-ico { position: absolute; left: 10px; top: 50%; transform: translateY(-50%); color: #94a3b8; pointer-events: none; z-index: 1; }

input[type="text"], input[type="url"], input[type="password"], select, textarea {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid #cbd5e1;
  border-radius: 7px;
  font-size: 12px;
  background: #ffffff;
  color: var(--ink);
  font-family: inherit;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.input-with-icon input[type="url"],
.input-with-icon input[type="text"],
.input-with-icon input {
  padding-left: 32px;
}
input:focus, select:focus, textarea:focus {
  outline: none;
  border-color: var(--teal);
  box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.12);
}
.field-hint {
  margin-top: 5px;
  font-size: 11px;
  line-height: 1.35;
  color: #b45309;
}
.field-hint.error { color: #b91c1c; }
.field-hint.muted { color: #64748b; }
input:disabled {
  background: #f1f5f9;
  color: #94a3b8;
  border-color: #e2e8f0;
  cursor: not-allowed;
}
input.input-err {
  border-color: #dc2626 !important;
  background: #fef2f2 !important;
}
.source-pill {
  margin-top: 8px;
  padding: 5px 8px;
  border-radius: 6px;
  background: #f1f5f9;
  border: 1px solid var(--border);
  font-size: 11px;
  color: #334155;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.extract-actions { display: flex; gap: 7px; align-items: stretch; }
.btn-danger-soft {
  background: #fef2f2;
  color: #b91c1c;
  border: 1px solid #fecaca;
  border-radius: 8px;
  padding: 9px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  flex-shrink: 0;
}
.btn-danger-soft:hover { background: #fee2e2; }
.post-list-section {
  margin-top: 6px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--border);
}
.post-list-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.post-list-summary { font-size: 11px; font-weight: 700; color: #334155; }
.post-list-controls { display: flex; align-items: center; gap: 8px; }
.mini-link-btn {
  background: none;
  border: none;
  padding: 0;
  color: var(--teal);
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.mini-link-btn:hover { text-decoration: underline; }
.post-list {
  max-height: 196px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 2px;
}
.post-item {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 7px 8px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: #ffffff;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.post-item.editing { border-color: var(--teal); background: var(--teal-soft); }
.post-item.saved { border-color: #bbf7d0; background: #f0fdf4; }
.post-item input[type="checkbox"] {
  width: auto;
  margin: 2px 0 0;
  accent-color: var(--teal);
  flex-shrink: 0;
  cursor: pointer;
}
.post-item-body {
  flex: 1;
  min-width: 0;
  background: none;
  border: none;
  padding: 0;
  text-align: left;
  cursor: pointer;
  font-family: inherit;
}
.post-item-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; }
.post-item-title { font-size: 11.5px; font-weight: 600; color: var(--ink); line-height: 1.3; word-break: break-word; }
.post-item-meta { margin-top: 2px; font-size: 10.5px; color: var(--muted); line-height: 1.3; }
.post-tag {
  font-size: 9.5px;
  font-weight: 700;
  padding: 1px 5px;
  border-radius: 4px;
  white-space: nowrap;
  flex-shrink: 0;
}
.post-tag.saved { background: #dcfce7; color: #166534; }
.post-tag.editing { background: #ccfbf1; color: #115e59; }
.editing-banner {
  margin-top: 8px;
  padding: 6px 8px;
  border-radius: 6px;
  background: #f0fdfa;
  border: 1px solid #99f6e4;
  font-size: 11px;
  font-weight: 600;
  color: #115e59;
}
.feedback-actions { margin-top: 6px; }

.divider-or {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 12px 0;
  font-size: 10.5px;
  color: #94a3b8;
  text-transform: uppercase;
  letter-spacing: 0.05em;
}
.divider-or::before, .divider-or::after { content: ""; flex: 1; height: 1px; background: var(--border); }

.hidden-file { display: none; }
.dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 4px;
  padding: 16px 12px;
  border: 1.5px dashed #cbd5e1;
  border-radius: 9px;
  background: #f8fafc;
  cursor: pointer;
  text-align: center;
  transition: border-color 140ms ease, background-color 140ms ease;
}
.dropzone:hover { border-color: var(--teal); background: var(--teal-soft); }
.dropzone.has-file { border-style: solid; border-color: #5eead4; background: var(--teal-soft); }
.drop-ico {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 34px;
  height: 34px;
  border-radius: 999px;
  background: #ffffff;
  border: 1px solid var(--border);
  color: var(--teal);
  margin-bottom: 2px;
}
.drop-title { font-size: 12px; font-weight: 600; color: var(--ink); max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.drop-sub { font-size: 11px; color: var(--muted); }
.link-clear {
  display: block;
  margin: 6px auto 0;
  background: none;
  border: none;
  color: #64748b;
  font-size: 11px;
  cursor: pointer;
  text-decoration: underline;
}

.two-col { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.two-col label, .kv-grid label { font-size: 11px; font-weight: 600; color: #475569; display: flex; flex-direction: column; gap: 4px; }
.kv-grid { display: flex; flex-direction: column; gap: 8px; margin-top: 8px; }

.btn-primary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  background: linear-gradient(180deg, #0f766e 0%, #0d6a63 100%);
  color: #ffffff;
  border: none;
  border-radius: 8px;
  padding: 9px 14px;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  box-shadow: 0 1px 2px rgba(15, 118, 110, 0.25);
  transition: filter 140ms ease, transform 80ms ease;
}
.btn-primary:hover:not(:disabled) { filter: brightness(1.06); }
.btn-primary:active:not(:disabled) { transform: translateY(0.5px); }
.btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }

.btn-soft {
  background: #f1f5f9;
  color: var(--ink);
  border: 1px solid #cbd5e1;
  border-radius: 7px;
  padding: 8px 11px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 140ms ease;
}
.btn-soft:hover { background: #e2e8f0; }

.btn-amber {
  margin-top: 8px;
  background: #b45309;
  color: #ffffff;
  border: none;
  border-radius: 7px;
  padding: 8px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn-amber:hover { background: #92400e; }

.btn-ghost {
  background: transparent;
  border: 1px dashed #cbd5e1;
  border-radius: 8px;
  padding: 7px 12px;
  color: #475569;
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
}
.btn-ghost:hover { border-color: var(--teal); color: var(--teal); background: var(--teal-soft); }

.feedback {
  margin-top: 10px;
  padding: 9px 11px;
  border-radius: 8px;
  background: var(--teal-soft);
  border: 1px solid #99f6e4;
}
.feedback.error { background: #fef2f2; border-color: #fecaca; }
.feedback.warning { background: #fffbeb; border-color: #fde68a; }
.feedback-text { margin: 0; font-size: 11.5px; line-height: 1.45; color: #115e59; }
.feedback.error .feedback-text { color: #991b1b; }
.feedback.warning .feedback-text { color: #92400e; }

.timer-box {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 7px;
  background: #fffbeb;
  border: 1px solid #fde68a;
  font-size: 11.5px;
  font-weight: 600;
  color: #92400e;
}
.timer-box.critical { background: #fef2f2; border-color: #fecaca; color: #991b1b; }

.profile-grid {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 8px;
  padding: 10px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border);
  font-size: 12px;
  color: #334155;
}
.profile-row { display: flex; justify-content: space-between; gap: 8px; }
.profile-key { color: var(--muted); font-size: 11px; }
.profile-val { font-weight: 500; color: var(--ink); text-align: right; }

.mini-dropzone { padding: 11px 10px; }
.doc-review {
  padding: 9px;
  border-radius: 8px;
  background: #f8fafc;
  border: 1px solid var(--border);
}
.doc-head-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.doc-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 5px;
  font-size: 10.5px;
  font-weight: 700;
  background: #e2e8f0;
  color: #1e293b;
}
.doc-badge.unpaid { background: #fef3c7; color: #92400e; }
.doc-badge.paid { background: #dcfce7; color: #166534; }
.doc-badge.admit { background: #ccfbf1; color: #115e59; }
.doc-match-hint { font-size: 10.5px; color: var(--teal); font-weight: 600; }
.doc-path {
  margin-top: 8px;
  padding: 6px 7px;
  border-radius: 6px;
  background: #ffffff;
  border: 1px solid var(--border);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  color: #475569;
  word-break: break-all;
}
.doc-val-box {
  padding: 8px 9px;
  border-radius: 7px;
  border: 1px solid var(--border);
  font-size: 10.5px;
  line-height: 1.4;
}
.doc-val-box.ok { background: #ecfdf5; border-color: #a7f3d0; color: #065f46; }
.doc-val-box.info { background: #f0f9ff; border-color: #7dd3fc; color: #0c4a6e; }
.doc-val-box.warn { background: #fffbeb; border-color: #fde68a; color: #92400e; }
.doc-val-box.err { background: #fef2f2; border-color: #fecaca; color: #991b1b; }
.doc-val-list { margin: 0; padding-left: 15px; display: flex; flex-direction: column; gap: 3px; }
.doc-action-row { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 7px; }
.doc-mini-btn { border: 1px solid var(--border); background: #fff; color: #1e293b; border-radius: 5px; padding: 4px 8px; font-size: 10px; font-weight: 600; cursor: pointer; }
.doc-mini-btn.primary { background: var(--teal); border-color: var(--teal); color: #fff; }
.doc-mini-btn.warn-active { background: #b45309; border-color: #b45309; color: #fff; }
.doc-mini-btn.sky-active { background: #0369a1; border-color: #0369a1; color: #fff; }
.doc-stored { padding: 6px 8px; border-radius: 6px; background: #f8fafc; border: 1px solid var(--border); font-size: 10px; color: #334155; display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.doc-stored-tag { display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 4px; border: 1px solid var(--border); background: #fff; color: var(--teal); font-weight: 600; text-decoration: none; cursor: pointer; }
.doc-stored-tag.dup { background: #fef3c7; border-color: #fcd34d; color: #92400e; }
.doc-override { margin-top: 7px; padding-top: 6px; border-top: 1px solid rgba(185, 28, 28, 0.2); font-size: 10.5px; font-weight: 600; color: #7f1d1d; }
.checkbox-row { display: flex; align-items: flex-start; gap: 8px; font-size: 12px; color: #334155; line-height: 1.4; }
.checkbox-row input { width: auto; margin-top: 2px; accent-color: var(--teal); }
.helper { margin: 0; font-size: 11.5px; color: var(--muted); line-height: 1.45; }
.meta-footer { display: flex; align-items: center; justify-content: space-between; font-size: 10px; color: var(--muted); padding: 0 2px; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 10.5px; }
.full { width: 100%; }
.mt { margin-top: 11px; }
.mt-sm { margin-top: 8px; }
.hidden { display: none !important; }

/* v1.9 look: matches the JobVault web app (teal + indigo gradients) */
body { background: linear-gradient(180deg, #f0fdfa 0%, #f8fafc 140px, #eef2ff 100%) fixed; }
.topbar {
  background: rgba(255, 255, 255, 0.85);
  backdrop-filter: blur(10px);
  border-bottom: 1px solid rgba(15, 118, 110, 0.15);
  box-shadow: 0 6px 18px -12px rgba(15, 118, 110, 0.5);
}
.topbar::before {
  content: "";
  position: absolute;
  left: 0; right: 0; top: 0;
  height: 3px;
  background: linear-gradient(90deg, #14b8a6, #34d399, #6366f1);
}
.logo-mark {
  width: 34px; height: 34px;
  border-radius: 10px;
  background: linear-gradient(135deg, #0d9488 0%, #6366f1 100%);
  box-shadow: 0 8px 18px -8px rgba(13, 148, 136, 0.9);
}
.brand { font-size: 15px; font-weight: 800; background: linear-gradient(90deg, #0f766e, #4f46e5); -webkit-background-clip: text; background-clip: text; color: transparent; }
.icon-btn { border-radius: 9px; }
.icon-btn:hover { background: #ccfbf1; color: #0f766e; transform: translateY(-1px); }
.stats-strip { background: transparent; border-bottom: none; gap: 8px; padding: 10px 14px 0; }
.stat-cell { background: #ffffff; border: 1px solid var(--border); border-radius: 12px; box-shadow: 0 6px 16px -12px rgba(15, 23, 42, 0.4); transition: transform 160ms ease, box-shadow 160ms ease; }
.stat-cell + .stat-cell { border-left: 1px solid var(--border); }
.stat-cell:hover { transform: translateY(-2px); box-shadow: 0 12px 22px -12px rgba(15, 118, 110, 0.5); }
.stat-val { font-size: 18px; font-weight: 800; }
.tabs { background: rgba(226, 232, 240, 0.8); border-radius: 12px; }
.tab { border-radius: 9px; }
.tab:hover { background: rgba(255, 255, 255, 0.7); }
.tab.active { background: linear-gradient(135deg, #0d9488, #14b8a6); color: #ffffff; box-shadow: 0 6px 14px -6px rgba(13, 148, 136, 0.9); }
.card { border-radius: 14px; box-shadow: 0 10px 24px -16px rgba(15, 23, 42, 0.45); transition: box-shadow 160ms ease; }
.card:hover { box-shadow: 0 14px 28px -14px rgba(15, 118, 110, 0.45); }
.card-title { font-weight: 800; }
input[type="text"], input[type="url"], input[type="password"], select, textarea { border-radius: 10px; padding: 9px 11px; }
input:hover:not(:disabled), select:hover, textarea:hover { border-color: #5eead4; }
.btn-primary { background: linear-gradient(135deg, #0d9488 0%, #0f766e 55%, #4f46e5 140%); border-radius: 10px; padding: 10px 15px; box-shadow: 0 10px 20px -10px rgba(13, 148, 136, 0.9); transition: transform 140ms ease, box-shadow 140ms ease, filter 140ms ease; }
.btn-primary:hover:not(:disabled) { transform: translateY(-1px); box-shadow: 0 14px 24px -10px rgba(13, 148, 136, 1); }
.btn-soft, .btn-ghost { border-radius: 10px; }
.gsi-btn { border-radius: 12px; height: 44px; box-shadow: 0 8px 18px -12px rgba(15, 23, 42, 0.5); }
.gsi-btn:hover:not(:disabled) { transform: translateY(-1px); border-color: #5eead4; }
.auth-gate { background: linear-gradient(160deg, #ffffff 0%, #f0fdfa 60%, #eef2ff 100%); }
.gate-hero h1 { background: linear-gradient(90deg, #0f766e, #4f46e5); -webkit-background-clip: text; background-clip: text; color: transparent; }
.feature-ico { border-radius: 9px; background: linear-gradient(135deg, #ccfbf1, #e0e7ff); }
.dropzone { border-radius: 12px; transition: transform 140ms ease, border-color 140ms ease, background-color 140ms ease; }
.dropzone:hover { transform: translateY(-1px); }
.post-item { border-radius: 10px; }

/* In-popup dropdown (native <select> lists open outside the popup window) */
.jv-select { position: relative; width: 100%; }
.jv-select select.jv-native { display: none !important; }
.jv-select-btn {
  position: relative; display: block; width: 100%; text-align: left;
  padding: 9px 30px 9px 11px; border: 1px solid #cbd5e1; border-radius: 10px;
  background: #ffffff; color: var(--ink); font-size: 12px; font-weight: 500; line-height: 1.35; font-family: inherit;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; cursor: pointer;
  transition: border-color 140ms ease, box-shadow 140ms ease;
}
.jv-select-btn::after {
  content: ''; position: absolute; right: 12px; top: 50%; width: 6px; height: 6px;
  border-right: 1.6px solid #64748b; border-bottom: 1.6px solid #64748b;
  transform: translateY(-70%) rotate(45deg);
}
.jv-select-btn:hover:not(:disabled) { border-color: #5eead4; }
.jv-select-btn.placeholder { color: #94a3b8; }
.jv-select-btn:disabled { background: #f1f5f9; color: #94a3b8; cursor: not-allowed; }
.jv-select.open .jv-select-btn, .jv-select-btn:focus-visible { outline: none; border-color: var(--teal); box-shadow: 0 0 0 3px rgba(15, 118, 110, 0.12); }
.jv-select-menu {
  position: absolute; left: 0; right: 0; top: calc(100% + 4px); z-index: 60;
  background: #ffffff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 4px;
  box-shadow: 0 18px 36px -14px rgba(15, 23, 42, 0.4);
}
.jv-select-menu input.jv-select-search { margin-bottom: 4px; padding: 7px 9px; }
.jv-select-list { max-height: 210px; overflow-y: auto; }
.jv-select-opt {
  display: block; width: 100%; text-align: left; border: 0; background: none; cursor: pointer;
  padding: 7px 9px; border-radius: 7px; font-size: 12px; font-weight: 500; line-height: 1.35;
  color: var(--ink); font-family: inherit; white-space: normal;
}
.jv-select-opt:hover:not(:disabled) { background: #f0fdfa; }
.jv-select-opt.active { background: #ccfbf1; color: #115e59; font-weight: 700; }
.jv-select-opt.muted { color: #94a3b8; }
.jv-select-opt:disabled { color: #cbd5e1; cursor: default; }
.jv-select-empty { padding: 8px 9px; font-size: 11.5px; color: #94a3b8; }
.ai-tag { font-size: 10.5px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: #fef3c7; color: #92400e; }
.ai-tag.ready { background: #ccfbf1; color: #115e59; }
`;
}

function buildBackgroundJs(defaultOrigin: string): string {
  return `const DEFAULT_API_BASE = ${JSON.stringify(defaultOrigin)};
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const ALARM_NAME = 'jobvault_alert_check';
const PAYMENT_WINDOW_HOURS = 72;

function getStorage(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, (res) => resolve(res || {})));
}

function setStorage(data) {
  return new Promise((resolve) => chrome.storage.local.set(data, resolve));
}

function escapeTab(title) {
  return "'" + String(title || 'Applications').replace(/'/g, "''") + "'";
}

async function getSilentToken() {
  const store = await getStorage(['jobvaultAuthSession']);
  const session = store.jobvaultAuthSession;
  if (session?.accessToken && Number(session.expiresAt || 0) > Date.now() + 30000) {
    return String(session.accessToken);
  }
  return new Promise((resolve) => {
    try {
      chrome.identity.getAuthToken({ interactive: false }, (token) => {
        if (chrome.runtime.lastError || !token) resolve(null);
        else resolve(token);
      });
    } catch (_) {
      resolve(null);
    }
  });
}

function getDeadlineStatusBst(endDate, nowMs) {
  const m = /^(\\d{4}-\\d{2}-\\d{2})(?:[T\\s]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(String(endDate || '').trim());
  if (!m) return null;
  const parts = m[1].split('-');
  const ey = Number(parts[0]), em = Number(parts[1]), ed = Number(parts[2]);
  const endDayMs = Date.UTC(ey, em - 1, ed);
  const check = new Date(endDayMs);
  if (check.getUTCFullYear() !== ey || check.getUTCMonth() !== em - 1 || check.getUTCDate() !== ed) {
    return null;
  }
  const hasTime = m[2] !== undefined && m[3] !== undefined;
  if (hasTime) {
    const hh = Number(m[2]), mm = Number(m[3]), ss = m[4] !== undefined ? Number(m[4]) : 0;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
    const targetMs = endDayMs + (hh * 3600 + mm * 60 + ss) * 1000 - 6 * 3600000;
    const diffMs = targetMs - nowMs;
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    const timeLabel = h12 + ':' + String(mm).padStart(2, '0') + ' ' + (hh >= 12 ? 'PM' : 'AM');
    const display = m[1] + ' · ' + timeLabel + ' BST';
    if (diffMs <= 0) return { expired: true, daysLeft: -1, shortLabel: 'closed', display, hasTime: true, hoursLeft: 0 };
    const totalMins = Math.ceil(diffMs / 60000);
    const hoursLeft = Math.floor(totalMins / 60);
    const minsLeft = totalMins % 60;
    if (hoursLeft < 1) return { expired: false, daysLeft: 0, shortLabel: totalMins + 'm', display, hasTime: true, hoursLeft };
    if (hoursLeft < 24) return { expired: false, daysLeft: 0, shortLabel: hoursLeft + 'h' + (minsLeft > 0 ? ' ' + minsLeft + 'm' : ''), display, hasTime: true, hoursLeft };
    const daysLeft = Math.floor(hoursLeft / 24);
    const remH = hoursLeft % 24;
    return { expired: false, daysLeft, shortLabel: daysLeft + 'd' + (remH > 0 ? ' ' + remH + 'h' : ''), display, hasTime: true, hoursLeft };
  }
  let todayStr;
  try {
    todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    todayStr = new Date(nowMs + 6 * 3600000).toISOString().slice(0, 10);
  }
  const tm = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(todayStr);
  if (!tm) return null;
  const todayDayMs = Date.UTC(Number(tm[1]), Number(tm[2]) - 1, Number(tm[3]));
  const daysLeft = Math.round((endDayMs - todayDayMs) / 86400000);
  return {
    expired: daysLeft < 0,
    daysLeft,
    shortLabel: daysLeft === 0 ? 'today' : daysLeft + 'd',
    display: m[1],
    hasTime: false,
    hoursLeft: daysLeft * 24,
  };
}

function evaluateRowAlert(row, nowMs) {
  const id = String(row[0] || '');
  const org = String(row[1] || '');
  const postName = String(row[2] || 'Job application');
  const endDate = String(row[8] || '').trim();
  const applyUrl = String(row[12] || '').trim();
  const status = String(row[13] || 'Studying').trim();
  const statusLower = status.toLowerCase();
  const paymentStatus = String(row[14] || 'Unpaid').trim();
  const paymentLower = paymentStatus.toLowerCase();
  const passwordRaw = String(row[17] || '').trim();
  const hasRealPassword = Boolean(passwordRaw) && !/^(n\\/?a|none|-+)$/i.test(passwordRaw);
  const notes = String(row[18] || '');
  const hasPaidDoc = /^(?:Applicant Copy \\(Paid\\)|Admit Card):\\s*https:\\/\\/drive\\.google\\.com\\//im.test(notes);
  const updatedAt = String(row[19] || '').trim();
  const appliedAt = String(row[20] || '').trim();

  const alreadyPaidOrClosed =
    paymentLower === 'paid' ||
    hasPaidDoc ||
    hasRealPassword ||
    statusLower === 'past deadline - needs setup' ||
    statusLower === 'paid & confirmed' ||
    statusLower === 'admit card ready' ||
    statusLower === 'exam done' ||
    statusLower === 'expired';

  if (
    !alreadyPaidOrClosed &&
    (statusLower === 'applied - payment pending' || paymentLower === 'pending' || Boolean(appliedAt))
  ) {
    const userId = String(row[16] || '').trim();
    const hasProof =
      Boolean(userId) ||
      /^(?:Applicant Copy \\((?:Unpaid|Paid)\\)|Application Document|Admit Card):\\s*https:\\/\\/drive\\.google\\.com\\//im.test(notes);
    if (appliedAt) {
      const parseApplied = (raw) => {
        const s = String(raw || '').trim();
        if (!s) return NaN;
        if (/(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(s)) return new Date(s).getTime();
        const m = /^(\\d{4})-(\\d{2})-(\\d{2})(?:[T\\s]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(s);
        if (m) {
          const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)) - 6 * 3600000;
          return ms;
        }
        return new Date(s).getTime();
      };
      const anchorMs = parseApplied(appliedAt);
      const updMs = parseApplied(updatedAt);
      const likelyAutoStamp = !hasProof && !Number.isNaN(anchorMs) && !Number.isNaN(updMs) && Math.abs(anchorMs - updMs) <= 5000;
      if (!likelyAutoStamp && !Number.isNaN(anchorMs)) {
        const diffMs = anchorMs + PAYMENT_WINDOW_HOURS * 3600000 - nowMs;
        if (diffMs <= 0) {
          return {
            key: id + ':payment',
            kind: 'payment',
            severity: 'critical',
            repeatEveryMs: 30 * 60 * 1000,
            title: 'Payment overdue (72h limit): ' + postName,
            message: (org ? org + ' — ' : '') + 'Unpaid past 72h. Check portal immediately so your application is not cancelled.',
            url: applyUrl,
          };
        }
        const hoursLeft = Math.floor(diffMs / 3600000);
        const minsLeft = Math.floor((diffMs % 3600000) / 60000);
        const repeatEveryMs =
          hoursLeft <= 12 ? 30 * 60 * 1000 : hoursLeft <= 24 ? 60 * 60 * 1000 : 4 * 60 * 60 * 1000;
        return {
          key: id + ':payment',
          kind: 'payment',
          severity: hoursLeft <= 12 ? 'critical' : 'warning',
          repeatEveryMs,
          title: 'Payment due in ' + hoursLeft + 'h ' + minsLeft + 'm: ' + postName,
          message: (org ? org + ' — ' : '') + 'Complete payment within 72h of applying to avoid automatic cancellation.',
          url: applyUrl,
        };
      }
    }
  }

  if (statusLower === 'studying' && endDate) {
    const dl = getDeadlineStatusBst(endDate, nowMs);
    if (dl && !dl.expired && dl.daysLeft <= 3) {
      const repeatEveryMs =
        dl.hasTime && dl.hoursLeft <= 6
          ? 30 * 60 * 1000
          : dl.daysLeft === 0
            ? 2 * 60 * 60 * 1000
            : 6 * 60 * 60 * 1000;
      return {
        key: id + ':deadline',
        kind: 'deadline',
        severity: dl.daysLeft <= 1 ? 'critical' : 'warning',
        repeatEveryMs,
        title: (dl.shortLabel === 'today' ? 'Closes today: ' : 'Closing in ' + dl.shortLabel + ': ') + postName,
        message: (org ? org + ' — ' : '') + 'Deadline is ' + dl.display + '. Apply before it closes.',
        url: applyUrl,
      };
    }
  }

  return null;
}

function updateBadge(alerts) {
  if (!alerts.length) {
    chrome.action.setBadgeText({ text: '' });
    return;
  }
  const hasCritical = alerts.some((a) => a.severity === 'critical');
  chrome.action.setBadgeBackgroundColor({ color: hasCritical ? '#b91c1c' : '#b45309' });
  chrome.action.setBadgeText({ text: String(alerts.length > 99 ? '99+' : alerts.length) });
}

async function fetchLatestRowsIfSignedIn(config) {
  if (!config?.spreadsheetId) return null;
  const token = await getSilentToken();
  if (!token) return null;
  const range = encodeURIComponent(escapeTab(config.applicationsTabName || 'Applications') + '!A2:U');
  const res = await fetch(
    SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range,
    { headers: { Authorization: 'Bearer ' + token } }
  );
  if (!res.ok) return null;
  const data = await res.json();
  const rows = Array.isArray(data.values) ? data.values.filter((r) => r && r.length) : [];
  await setStorage({ jobvaultCachedJobs: rows, jobvaultCachedJobsAt: Date.now() });
  return rows;
}

async function evaluateAndNotify(rows, config, { forceNotify = false, allowDesktopNotify = true } = {}) {
  const store = await getStorage([
    'jobvaultNotifiedAt',
    'jobvaultActiveAlertNotifs',
    'jobvaultNotifTargets',
    'jobvaultAlertPrefs',
  ]);
  const prefs = store.jobvaultAlertPrefs || { enabled: true, intervalMinutes: 30 };
  const nowMs = Date.now();

  const alerts = [];
  for (const row of rows) {
    const alert = evaluateRowAlert(row, nowMs);
    if (alert) alerts.push(alert);
  }

  updateBadge(alerts);

  const notifiedAt = { ...(store.jobvaultNotifiedAt || {}) };
  const activeNotifs = { ...(store.jobvaultActiveAlertNotifs || {}) };
  const targets = { ...(store.jobvaultNotifTargets || {}) };
  const activeKeys = new Set(alerts.map((a) => a.key));

  // Clear notifications & cooldown history for alerts that are resolved (e.g. already paid).
  for (const oldKey of Object.keys(activeNotifs)) {
    if (!activeKeys.has(oldKey)) {
      const oldNotifId = activeNotifs[oldKey];
      if (oldNotifId) {
        try { chrome.notifications.clear(oldNotifId); } catch (_) {}
        delete targets[oldNotifId];
      }
      delete activeNotifs[oldKey];
      delete notifiedAt[oldKey];
    }
  }
  for (const oldKey of Object.keys(notifiedAt)) {
    if (!activeKeys.has(oldKey)) {
      delete notifiedAt[oldKey];
    }
  }

  if (!allowDesktopNotify || (prefs.enabled === false && !forceNotify)) {
    await setStorage({
      jobvaultNotifiedAt: notifiedAt,
      jobvaultActiveAlertNotifs: activeNotifs,
      jobvaultNotifTargets: targets,
    });
    return { alertCount: alerts.length, notified: 0 };
  }

  let notifiedCount = 0;

  for (const alert of alerts) {
    const lastTs = Number(notifiedAt[alert.key] || 0);
    if (!forceNotify && nowMs - lastTs < alert.repeatEveryMs) {
      continue;
    }
    const prevNotifId = activeNotifs[alert.key];
    if (prevNotifId) {
      try { chrome.notifications.clear(prevNotifId); } catch (_) {}
      delete targets[prevNotifId];
    }
    const notifId = 'jv_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    const fallbackSheetUrl = config.spreadsheetId
      ? 'https://docs.google.com/spreadsheets/d/' + config.spreadsheetId + '/edit'
      : '';
    const targetUrl = /^https?:\\/\\//i.test(alert.url || '') ? alert.url : fallbackSheetUrl;
    if (targetUrl) targets[notifId] = targetUrl;

    chrome.notifications.create(notifId, {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: alert.title,
      message: alert.message,
      priority: alert.severity === 'critical' ? 2 : 1,
      requireInteraction: alert.severity === 'critical',
    });

    notifiedAt[alert.key] = nowMs;
    activeNotifs[alert.key] = notifId;
    notifiedCount += 1;
    if (notifiedCount >= 3 && !forceNotify) break;
  }

  await setStorage({
    jobvaultNotifiedAt: notifiedAt,
    jobvaultActiveAlertNotifs: activeNotifs,
    jobvaultNotifTargets: targets,
  });
  return { alertCount: alerts.length, notified: notifiedCount };
}

async function checkAlerts(forceNotify = false) {
  const store = await getStorage(['jobvaultConfig', 'jobvaultCachedJobsAt']);
  const config = store.jobvaultConfig || {};

  const liveRows = await fetchLatestRowsIfSignedIn(config);
  const nowMs = Date.now();
  const cacheAgeMs = store.jobvaultCachedJobsAt ? nowMs - Number(store.jobvaultCachedJobsAt) : Infinity;

  // Never fire payment/deadline alerts from stale cached rows when the live Sheet could not be verified.
  if (!liveRows) {
    if (cacheAgeMs > 2 * 60 * 60 * 1000) {
      updateBadge([]);
    }
    return { alertCount: 0, notified: 0, stale: true };
  }

  return evaluateAndNotify(liveRows, config, { forceNotify, allowDesktopNotify: true });
}

async function scheduleAlarm() {
  const store = await getStorage(['jobvaultAlertPrefs']);
  const intervalMinutes = Math.max(15, Number(store.jobvaultAlertPrefs?.intervalMinutes) || 30);
  chrome.alarms.clear(ALARM_NAME, () => {
    chrome.alarms.create(ALARM_NAME, { periodInMinutes: intervalMinutes, delayInMinutes: 1 });
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const store = await getStorage(['jobvaultConfig', 'jobvaultAlertPrefs']);
  if (!store.jobvaultConfig) {
    await setStorage({ jobvaultConfig: { apiBaseUrl: DEFAULT_API_BASE } });
  }
  if (!store.jobvaultAlertPrefs) {
    await setStorage({ jobvaultAlertPrefs: { enabled: true, intervalMinutes: 30 } });
  }
  await scheduleAlarm();
});

chrome.runtime.onStartup.addListener(() => {
  scheduleAlarm();
  checkAlerts(false);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === ALARM_NAME) {
    checkAlerts(false);
  }
});

chrome.notifications.onClicked.addListener(async (notifId) => {
  const store = await getStorage(['jobvaultNotifTargets']);
  const targets = store.jobvaultNotifTargets || {};
  const url = targets[notifId];
  if (url && /^https?:\\/\\//i.test(url)) {
    chrome.tabs.create({ url });
  }
  chrome.notifications.clear(notifId);
});

chrome.runtime.onMessageExternal.addListener((message, sender, sendResponse) => {
  const isConnect = message?.type === 'JOBVAULT_CONNECT_SESSION';
  const isSync = message?.type === 'JOBVAULT_SYNC_ROWS';
  if (!isConnect && !isSync) {
    return false;
  }
  getStorage(['jobvaultConfig', 'jobvaultAccountSheets', 'jobvaultAi']).then(async (store) => {
    try {
      const cfg = store.jobvaultConfig || {};
      const allowedBase = String(cfg.apiBaseUrl || DEFAULT_API_BASE);
      const expectedOrigin = new URL(allowedBase).origin;
      const senderOrigin = sender.url ? new URL(sender.url).origin : '';
      if (!senderOrigin || senderOrigin !== expectedOrigin) {
        sendResponse({ ok: false, error: 'Origin mismatch.' });
        return;
      }

      const token = String(message.accessToken || '').trim();
      const email = String(message.email || '').trim();
      if (isConnect && (!token || token.length < 20)) {
        sendResponse({ ok: false, error: 'Missing Google sign-in token.' });
        return;
      }
      if (token && token.length >= 20) {
        const expiresIn = Math.max(60, Number(message.expiresIn || 3500) - 60);
        await setStorage({
          jobvaultAuthSession: {
            accessToken: token,
            expiresAt: Date.now() + expiresIn * 1000,
            email,
          },
        });
      }

      const nextConfig = { ...cfg, apiBaseUrl: allowedBase };
      const accountSheets = store.jobvaultAccountSheets || {};
      if (message.spreadsheetId) {
        const sid = String(message.spreadsheetId).trim();
        nextConfig.spreadsheetId = sid;
        if (message.applicationsTabName) {
          nextConfig.applicationsTabName = String(message.applicationsTabName).trim();
        }
        if (message.profileTabName) {
          nextConfig.profileTabName = String(message.profileTabName).trim();
        }
        if (email) accountSheets[email] = sid;
      }
      await setStorage({ jobvaultConfig: nextConfig, jobvaultAccountSheets: accountSheets });

      const ownAi = store.jobvaultAi || {};
      const webAi = message.ai;
      if (webAi && (webAi.provider === 'gemini' || webAi.provider === 'groq')
        && (webAi.gemini?.apiKey || webAi.groq?.apiKey)
        && (isConnect ? !(ownAi.gemini?.apiKey || ownAi.groq?.apiKey) : !(ownAi.gemini?.apiKey || ownAi.groq?.apiKey))) {
        await setStorage({
          jobvaultAi: {
            provider: webAi.provider,
            gemini: { model: String(webAi.gemini?.model || ''), apiKey: String(webAi.gemini?.apiKey || '') },
            groq: { model: String(webAi.groq?.model || ''), apiKey: String(webAi.groq?.apiKey || '') },
          },
        });
      }

      if (Array.isArray(message.rows)) {
        const cleanRows = message.rows.filter((r) => Array.isArray(r) && r.length > 0);
        await setStorage({ jobvaultCachedJobs: cleanRows, jobvaultCachedJobsAt: Date.now() });
        // Immediately clear resolved OS notifications & refresh badge without popping new alerts mid-edit.
        await evaluateAndNotify(cleanRows, nextConfig, { forceNotify: false, allowDesktopNotify: false });
      } else {
        checkAlerts(false);
      }

      sendResponse({ ok: true, synced: Array.isArray(message.rows) });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || 'Failed to sync with extension.' });
    }
  });
  return true;
});

const DOWNLOAD_TIMEOUT_MS = 75000;
const EXTRACT_TIMEOUT_MS = 180000;
let activeExtractController = null;
let activeExtractRunId = '';

function isRestrictedBrowserUrl(raw) {
  return /^(chrome|chrome-extension|edge|about|view-source|devtools|brave):/i.test(String(raw || '').trim());
}

function isMediaOrPdfUrl(raw) {
  try {
    const u = new URL(raw);
    return /\\.(pdf|png|jpe?g|webp)(\\?|$)/i.test(u.pathname + u.search);
  } catch (_) {
    return /\\.(pdf|png|jpe?g|webp)(\\?|$)/i.test(String(raw || ''));
  }
}

function isJobVaultAppUrl(raw, apiBase) {
  try {
    const target = new URL(raw);
    const app = new URL(apiBase);
    if (target.origin !== app.origin) return false;
    return !isMediaOrPdfUrl(raw);
  } catch (_) {
    return false;
  }
}

async function setExtractError(error, opts = {}) {
  await setStorage({
    jobvaultExtractState: {
      status: 'error',
      stage: '',
      runId: opts.runId || '',
      error,
      isHtmlError: Boolean(opts.isHtmlError),
      needsAi: Boolean(opts.needsAi),
      sourceType: opts.sourceType || 'url',
      fileName: opts.fileName || '',
      pdfUrl: opts.pdfUrl || '',
      extracted: null,
      savedPostIndices: [],
      updatedAt: Date.now(),
    },
  });
}

async function runBackgroundExtract(payload, pdfUrl, meta = {}) {
  const stored = await getStorage(['jobvaultConfig', 'jobvaultAuthSession', 'jobvaultAi']);
  const cfg = stored.jobvaultConfig || {};
  const session = stored.jobvaultAuthSession || {};
  const aiStore = stored.jobvaultAi || {};
  const aiProvider = aiStore.provider === 'groq' ? 'groq' : 'gemini';
  const ai = { provider: aiProvider, model: String(aiStore[aiProvider]?.model || ''), apiKey: String(aiStore[aiProvider]?.apiKey || '') };
  const token = String(session.accessToken || '');
  const base = String(cfg.apiBaseUrl || DEFAULT_API_BASE || '').replace(/\\/+$/, '');
  const sourceType = meta.sourceType || (payload?.pdfBase64 ? 'file' : 'url');
  const fileName = String(meta.fileName || '');
  const cleanUrl = sourceType === 'url' ? String(pdfUrl || payload?.pdfUrl || '').trim() : '';

  if (!token || Number(session.expiresAt || 0) <= Date.now()) {
    await setExtractError('Your Google session expired. Please sign in again.', { sourceType, fileName, pdfUrl: cleanUrl });
    return { ok: false, error: 'Session expired.' };
  }

  if (!base) {
    await setExtractError('Extraction server URL is missing in Settings.', { sourceType, fileName, pdfUrl: cleanUrl });
    return { ok: false, error: 'Missing server URL.' };
  }

  if (!ai.apiKey) {
    await setExtractError('AI is not set up yet. Open Settings → AI for extraction, choose a provider and add your API key.', { sourceType, fileName, pdfUrl: cleanUrl, needsAi: true });
    return { ok: false, error: 'AI not set up.' };
  }

  if (sourceType === 'url') {
    if (!cleanUrl) {
      await setExtractError('Please enter a circular PDF link or upload a file.', { sourceType, pdfUrl: '' });
      return { ok: false, error: 'Missing URL.' };
    }
    if (isRestrictedBrowserUrl(cleanUrl)) {
      await setExtractError('Browser internal pages cannot be extracted. Open a circular PDF link or upload the PDF file.', { sourceType, pdfUrl: cleanUrl });
      return { ok: false, error: 'Restricted URL.' };
    }
    if (!/^https?:\\/\\//i.test(cleanUrl)) {
      await setExtractError('Please enter a valid http:// or https:// circular PDF link.', { sourceType, pdfUrl: cleanUrl });
      return { ok: false, error: 'Invalid URL.' };
    }
    if (isJobVaultAppUrl(cleanUrl, base)) {
      await setExtractError('That URL is the JobVault web app itself, not a circular PDF. Switch to the circular PDF tab or upload the PDF file below.', { sourceType, pdfUrl: cleanUrl });
      return { ok: false, error: 'App homepage URL.' };
    }
  }

  if (activeExtractController) {
    try { activeExtractController.abort(); } catch (_) {}
    activeExtractController = null;
  }

  const runId = 'ext_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
  const overallStartedAt = Date.now();
  activeExtractRunId = runId;

  // Keep MV3 service worker awake while waiting for slow portal downloads / AI extraction
  const keepAliveId = setInterval(() => {
    try {
      chrome.runtime.getPlatformInfo(() => {});
    } catch (_) {}
  }, 20000);

  let activeStage = sourceType === 'url' ? 'downloading' : 'reading';
  let timedOut = false;
  let timeoutId = null;

  const beginStageController = (stageName, timeoutMs) => {
    activeStage = stageName;
    timedOut = false;
    if (timeoutId) clearTimeout(timeoutId);
    const ctrl = new AbortController();
    activeExtractController = ctrl;
    timeoutId = setTimeout(() => {
      timedOut = true;
      try { ctrl.abort(); } catch (_) {}
    }, timeoutMs);
    return ctrl;
  };

  try {
    let extractPayload = payload;

    // Stage 1: For URLs, download via /api/preview-circular first so each HTTP request stays
    // short under proxy timeouts and slow-portal failures surface immediately with real errors.
    if (sourceType === 'url') {
      await setStorage({
        jobvaultExtractState: {
          status: 'extracting',
          stage: 'downloading',
          runId,
          error: '',
          isHtmlError: false,
          sourceType,
          fileName,
          pdfUrl: cleanUrl,
          extracted: null,
          savedPostIndices: [],
          startedAt: overallStartedAt,
          stageStartedAt: Date.now(),
          updatedAt: Date.now(),
        },
      });

      const dlCtrl = beginStageController('downloading', DOWNLOAD_TIMEOUT_MS);
      const dlRes = await fetch(base + '/api/preview-circular', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + token,
        },
        body: JSON.stringify({ pdfUrl: cleanUrl }),
        signal: dlCtrl.signal,
      });

      if (activeExtractRunId !== runId) {
        return { ok: false, cancelled: true };
      }

      const dlContentType = (dlRes.headers.get('content-type') || '').toLowerCase();
      if (!dlRes.ok) {
        const errRaw = await dlRes.text();
        if (dlContentType.includes('text/html') || /^\\s*<!doctype|^\\s*<html/i.test(errRaw)) {
          await setExtractError(
            'This server link returned a webpage instead of the PDF. Click below to open it in the JobVault web app and extract it.',
            { runId, isHtmlError: true, sourceType, fileName, pdfUrl: cleanUrl }
          );
          return { ok: false, isHtmlError: true };
        }
        let errMsg = 'Could not download circular PDF from that portal link.';
        try {
          const parsedErr = JSON.parse(errRaw);
          if (parsedErr?.error) errMsg = parsedErr.error;
        } catch (_) {}
        throw new Error(errMsg);
      }

      if (dlContentType.includes('text/html')) {
        if (dlRes.body && typeof dlRes.body.cancel === 'function') {
          dlRes.body.cancel().catch(() => {});
        }
        await setExtractError(
          'The link returned a webpage instead of a PDF file. Download the PDF from your browser and upload it directly below.',
          { runId, isHtmlError: false, sourceType, fileName, pdfUrl: cleanUrl }
        );
        return { ok: false, error: 'HTML instead of PDF.' };
      }

      // Server has already downloaded & cached the PDF in memory before sending headers.
      // Cancel downloading the binary stream into the extension and send tiny JSON to Stage 2
      // (identical to how the JobVault web app extracts URLs).
      if (dlRes.body && typeof dlRes.body.cancel === 'function') {
        dlRes.body.cancel().catch(() => {});
      }
      extractPayload = {
        pdfUrl: cleanUrl,
        sourceUrl: cleanUrl,
      };
    }

    // Stage 2: Send file bytes (for uploads) or tiny { pdfUrl, sourceUrl } (for cached URLs)
    await setStorage({
      jobvaultExtractState: {
        status: 'extracting',
        stage: 'reading',
        runId,
        error: '',
        isHtmlError: false,
        sourceType,
        fileName,
        pdfUrl: cleanUrl,
        extracted: null,
        savedPostIndices: [],
        startedAt: overallStartedAt,
        stageStartedAt: Date.now(),
        updatedAt: Date.now(),
      },
    });

    const exCtrl = beginStageController('reading', EXTRACT_TIMEOUT_MS);
    const res = await fetch(base + '/api/extract-circular', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + token,
      },
      body: JSON.stringify({ ...extractPayload, ai }),
      signal: exCtrl.signal,
    });

    if (activeExtractRunId !== runId) {
      return { ok: false, cancelled: true };
    }

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawBody = await res.text();
    const looksLikeHtml = contentType.includes('text/html') || /^\\s*<!doctype|^\\s*<html/i.test(rawBody);

    if (looksLikeHtml) {
      await setExtractError(
        'This server link returned a webpage instead of API JSON. Click below to open this PDF directly in the JobVault web app and extract it.',
        { runId, isHtmlError: true, sourceType, fileName, pdfUrl: cleanUrl }
      );
      return { ok: false, isHtmlError: true };
    }

    let json;
    try {
      json = JSON.parse(rawBody);
    } catch (_) {
      throw new Error('Server returned an unexpected response. Try downloading the PDF and uploading it directly.');
    }

    if (!res.ok) {
      throw Object.assign(new Error(json?.error || 'Extraction failed.'), { code: json?.code || '' });
    }

    if (!json?.extracted) {
      throw new Error('No job circular details were found. Make sure the link or file is a readable job circular PDF/image.');
    }

    await setStorage({
      jobvaultExtractState: {
        status: 'done',
        stage: '',
        runId,
        error: '',
        isHtmlError: false,
        sourceType,
        fileName,
        pdfUrl: cleanUrl,
        extracted: json.extracted,
        savedPostIndices: [],
        updatedAt: Date.now(),
      },
    });

    const postCount = Array.isArray(json.extracted.additionalPosts) ? json.extracted.additionalPosts.length : 1;
    const notifMsg = postCount > 1
      ? postCount + ' positions found — First: ' + (json.extracted.postName || 'Job post') + '. Open JobVault to select and save.'
      : (json.extracted.postName || 'Job details') + ' extracted. Open JobVault to review and save to your Sheet.';

    chrome.notifications.create('jv_extract_' + Date.now(), {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'JobVault — Circular ready',
      message: notifMsg,
      priority: 1,
    });

    return { ok: true, extracted: json.extracted };
  } catch (err) {
    if (activeExtractRunId !== runId) {
      return { ok: false, cancelled: true };
    }
    const isAbort = err?.name === 'AbortError' || /abort/i.test(String(err?.message || ''));
    const rawMsg = String(err?.message || '');
    const isNetworkErr = /failed to fetch|networkerror|load failed/i.test(rawMsg);
    const msg = timedOut
      ? (activeStage === 'downloading'
          ? 'The portal took too long to send this PDF (over 75s). Download the PDF in your browser and upload it directly below.'
          : 'Reading this circular took too long (over 3 min). Please retry, or try uploading a clearer/smaller copy.')
      : isAbort
        ? 'Extraction cancelled.'
        : isNetworkErr
          ? 'Could not reach ' + base + ' (' + rawMsg + '). Check your internet connection or Settings → Extraction Server URL.'
          : (rawMsg || 'Extraction failed.');

    if (isAbort && !timedOut) {
      await setStorage({
        jobvaultExtractState: {
          status: 'idle',
          stage: '',
          runId,
          error: '',
          isHtmlError: false,
          sourceType,
          fileName,
          pdfUrl: cleanUrl,
          extracted: null,
          savedPostIndices: [],
          updatedAt: Date.now(),
        },
      });
      return { ok: false, cancelled: true };
    }

    await setExtractError(msg, { runId, isHtmlError: false, sourceType, fileName, pdfUrl: cleanUrl, needsAi: err?.code === 'AI_SETUP' || err?.code === 'AI_KEY' });
    return { ok: false, error: msg };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    clearInterval(keepAliveId);
    if (activeExtractRunId === runId) {
      activeExtractController = null;
      activeExtractRunId = '';
    }
  }
}

function cancelActiveExtract() {
  activeExtractRunId = '';
  if (activeExtractController) {
    try { activeExtractController.abort(); } catch (_) {}
    activeExtractController = null;
  }
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'JOBVAULT_START_EXTRACT') {
    runBackgroundExtract(message.payload || {}, message.pdfUrl || '', message.meta || {})
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err?.message || 'Extraction failed.' }));
    return true;
  }
  if (message?.type === 'JOBVAULT_CANCEL_EXTRACT') {
    cancelActiveExtract();
    chrome.storage.local.set({
      jobvaultExtractState: {
        status: 'idle',
        runId: '',
        error: '',
        isHtmlError: false,
        sourceType: '',
        fileName: '',
        pdfUrl: '',
        extracted: null,
        savedPostIndices: [],
        updatedAt: Date.now(),
      },
    }, () => sendResponse({ ok: true }));
    return true;
  }
  if (message?.type === 'JOBVAULT_CLEAR_EXTRACT') {
    cancelActiveExtract();
    chrome.storage.local.remove(['jobvaultExtractState', 'jobvaultExtractDraftUrl'], () => {
      sendResponse({ ok: true });
    });
    return true;
  }
  if (message?.type === 'JOBVAULT_CHECK_ALERTS') {
    checkAlerts(Boolean(message.force))
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ error: err?.message || 'Alert check failed.' }));
    return true;
  }
  if (message?.type === 'JOBVAULT_RESCHEDULE_ALARM') {
    scheduleAlarm().then(() => sendResponse({ ok: true }));
    return true;
  }
  if (message?.type === 'JOBVAULT_TEST_NOTIFICATION') {
    chrome.notifications.create('jv_test_' + Date.now(), {
      type: 'basic',
      iconUrl: 'icons/icon128.png',
      title: 'JobVault payment alert test',
      message: 'Notifications are active. You will be reminded repeatedly before any 72-hour unpaid payment deadline.',
      priority: 2,
    });
    sendResponse({ ok: true });
    return true;
  }
  return false;
});
`;
}

function buildContentJs(): string {
  return `function matchFieldKey(el) {
  const labelEl = el.id ? document.querySelector('label[for="' + CSS.escape(el.id) + '"]') : null;
  const wrappedLabel = el.closest ? el.closest('label') : null;
  const parts = [
    el.getAttribute('name') || '',
    el.getAttribute('id') || '',
    el.getAttribute('placeholder') || '',
    el.getAttribute('aria-label') || '',
    labelEl ? labelEl.textContent || '' : '',
    wrappedLabel ? wrappedLabel.textContent || '' : ''
  ];
  const hay = parts.join(' ').toLowerCase();

  if (/(father|pita)/.test(hay)) return 'fatherName';
  if (/(mother|mata)/.test(hay)) return 'motherName';
  if (/(date\\s*of\\s*birth|\\bdob\\b|birth\\s*date)/.test(hay)) return 'dateOfBirth';
  if (/(national\\s*id|\\bnid\\b|id\\s*card)/.test(hay)) return 'nidNumber';
  if (/(present|current|mailing).*(address)/.test(hay)) return 'presentAddress';
  if (/(permanent).*(address)/.test(hay)) return 'permanentAddress';
  if (/e-?mail/.test(hay)) return 'email';
  if (/(mobile|phone|contact\\s*no|cell)/.test(hay)) return 'phone';
  if (/nationality|citizen/.test(hay)) return 'nationality';
  if (/gender|\\bsex\\b/.test(hay)) return 'gender';
  if (/quota/.test(hay)) return 'quota';
  if (/skill/.test(hay)) return 'skills';
  if (/ssc.*(gpa|cgpa|result)/.test(hay)) return 'sscGpa';
  if (/ssc.*board/.test(hay)) return 'sscBoard';
  if (/ssc.*year/.test(hay)) return 'sscYear';
  if (/hsc.*(gpa|cgpa|result)/.test(hay)) return 'hscGpa';
  if (/hsc.*board/.test(hay)) return 'hscBoard';
  if (/hsc.*year/.test(hay)) return 'hscYear';
  if (/(grad|bachelor|honours|bsc|bba|ba).*(cgpa|gpa|result)/.test(hay)) return 'graduationCgpa';
  if (/(grad|bachelor|honours|bsc|bba|ba).*(univ|instit)/.test(hay)) return 'graduationUniversity';
  if (/(grad|bachelor|honours|bsc|bba|ba).*year/.test(hay)) return 'graduationYear';
  if (/(master|msc|mba|ma).*(cgpa|gpa|result)/.test(hay)) return 'mastersCgpa';
  if (/(master|msc|mba|ma).*(univ|instit)/.test(hay)) return 'mastersUniversity';
  if (/(master|msc|mba|ma).*year/.test(hay)) return 'mastersYear';
  if (/(applicant|candidate|full)?\\s*name/.test(hay) && !/(user|org|company|post|bank|father|mother)/.test(hay)) return 'fullName';
  return null;
}

function fillElement(el, value) {
  if (!value) return false;
  if (el.tagName === 'SELECT') {
    const target = String(value).toLowerCase();
    for (const opt of el.options) {
      if (opt.text.toLowerCase().includes(target) || opt.value.toLowerCase() === target) {
        el.value = opt.value;
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.style.outline = '2px solid #0f766e';
        return true;
      }
    }
    return false;
  }
  const type = (el.getAttribute('type') || 'text').toLowerCase();
  if (type === 'password' || type === 'hidden' || type === 'file' || type === 'submit' || type === 'button') {
    return false;
  }
  const setter = Object.getOwnPropertyDescriptor(
    el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
    'value'
  )?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.style.outline = '2px solid #0f766e';
  return true;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'JOBVAULT_AUTOFILL' && message.profile) {
    const fields = document.querySelectorAll('input, textarea, select');
    let filledCount = 0;
    for (const el of fields) {
      if (el.disabled || el.readOnly) continue;
      const key = matchFieldKey(el);
      if (key && message.profile[key]) {
        if (fillElement(el, message.profile[key])) {
          filledCount += 1;
        }
      }
    }
    sendResponse({ filledCount });
    return true;
  }
  return false;
});
`;
}

function buildPopupJs(defaults: {
  apiBaseUrl: string;
  spreadsheetId: string;
  applicationsTabName: string;
  profileTabName: string;
  profile: AutofillProfile;
  useNativeChromeOAuth: boolean;
}): string {
  return `const DEFAULTS = ${JSON.stringify(defaults, null, 2)};
const AI_PROVIDERS = ${JSON.stringify(AI_PROVIDERS)};
const HEADERS = ${JSON.stringify([...APPLICATION_HEADERS])};
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE_API = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3/files';
const ROOT_DRIVE_FOLDER = 'JobVault Documents';
const PAYMENT_WINDOW_HOURS = 72;
const MAX_UPLOAD_BYTES = 14 * 1024 * 1024;
const EXTRACT_STALE_MS = 265000;

let config = { ...DEFAULTS };
let cachedProfile = { ...(DEFAULTS.profile || {}) };
let alertPrefs = { enabled: true, intervalMinutes: 30 };
let aiConfig = { provider: 'gemini', gemini: { model: '', apiKey: '' }, groq: { model: '', apiKey: '' } };
let accessToken = null;
let userEmail = '';
let loadedJobs = [];
let extractedPosts = [];
let lastExtractedCircular = null;
let lastExtractRunId = '';
let currentExtractState = null;
let selectedPostIdx = -1;
let checkedPostIndices = new Set();
let savedPostIndices = new Set();
let extractTickerId = null;
let pendingHandoffUrl = '';
let selectedDocFile = null;
let extractedDocInfo = null;
let selectedDocType = 'applicant_unpaid';
let lastSavedDocDriveUrl = '';

const $ = (id) => document.getElementById(id);

function showFeedback(boxId, msgId, text, tone = 'ok') {
  const box = $(boxId);
  const el = $(msgId);
  if (!text) {
    box.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  box.classList.remove('hidden', 'error', 'warning');
  if (tone === 'error') box.classList.add('error');
  if (tone === 'warning') box.classList.add('warning');
}

function setGateNote(text, isError = false) {
  const el = $('gateStatus');
  if (!text) {
    el.classList.add('hidden');
    el.textContent = '';
    return;
  }
  el.textContent = text;
  el.classList.remove('hidden');
  el.classList.toggle('error', isError);
}

function escapeTab(title) {
  return "'" + String(title || 'Applications').replace(/'/g, "''") + "'";
}

function getStorage(keys) {
  return new Promise((resolve) => chrome.storage.local.get(keys, (res) => resolve(res || {})));
}

function setStorage(data) {
  return new Promise((resolve) => chrome.storage.local.set(data, resolve));
}

function removeStorage(keys) {
  return new Promise((resolve) => chrome.storage.local.remove(keys, resolve));
}

function getNativeChromeToken(interactive) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message || 'Google sign-in was cancelled.'));
        return;
      }
      resolve({ accessToken: token, expiresIn: 3500 });
    });
  });
}

async function signInInteractive() {
  if (DEFAULTS.useNativeChromeOAuth) {
    const result = await getNativeChromeToken(true);
    const expiresAt = Date.now() + Math.max(60, Number(result.expiresIn) - 60) * 1000;
    await setStorage({ jobvaultAuthSession: { accessToken: result.accessToken, expiresAt } });
    return result.accessToken;
  }
  const base = (config.apiBaseUrl || DEFAULTS.apiBaseUrl).replace(/\\/+$/, '');
  const connectUrl = base + '/?ext_connect=1&ext_id=' + encodeURIComponent(chrome.runtime.id);
  chrome.tabs.create({ url: connectUrl });
  return null;
}

async function restoreStoredToken() {
  const store = await getStorage(['jobvaultAuthSession']);
  const session = store.jobvaultAuthSession;
  if (session?.accessToken && Number(session.expiresAt || 0) > Date.now() + 30000) {
    return String(session.accessToken);
  }
  if (DEFAULTS.useNativeChromeOAuth) {
    const res = await getNativeChromeToken(false);
    const expiresAt = Date.now() + Math.max(60, Number(res.expiresIn) - 60) * 1000;
    await setStorage({ jobvaultAuthSession: { accessToken: res.accessToken, expiresAt } });
    return res.accessToken;
  }
  throw new Error('No active session');
}

function clearAuthToken(token) {
  return new Promise((resolve) => {
    if (DEFAULTS.useNativeChromeOAuth && token) {
      chrome.identity.removeCachedAuthToken({ token }, () => resolve());
    } else {
      resolve();
    }
  });
}

async function apiFetch(url, init = {}) {
  if (!accessToken) throw new Error('Please sign in with Google first.');
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  if (res.status === 401) {
    await clearAuthToken(accessToken);
    await removeStorage(['jobvaultAuthSession']);
    accessToken = null;
    showSignedOut('Your Google session expired. Please sign in again.', true);
    throw new Error('Session expired.');
  }
  if (!res.ok) {
    let msg = 'Google API error (' + res.status + ')';
    try {
      const body = await res.json();
      if (body?.error?.message) msg = body.error.message;
    } catch (_) {}
    throw new Error(msg);
  }
  return res.json();
}

function showSignedOut(notice = '', isError = false) {
  $('authGate').classList.remove('hidden');
  $('appShell').classList.add('hidden');
  $('headerActions').classList.add('hidden');
  $('accountLabel').textContent = 'Personal Job Tracker';
  setGateNote(notice, isError);
}

function showSignedIn() {
  $('authGate').classList.add('hidden');
  $('appShell').classList.remove('hidden');
  $('headerActions').classList.remove('hidden');
}

async function fetchUserEmail() {
  try {
    const info = await apiFetch('https://oauth2.googleapis.com/tokeninfo?access_token=' + encodeURIComponent(accessToken));
    userEmail = String(info.email || '');
  } catch (_) {
    userEmail = '';
  }
}

async function createPersonalVaultSheet(title = 'Personal Job Vault') {
  const created = await apiFetch(SHEETS_API, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title },
      sheets: [
        { properties: { title: 'Applications', index: 0, gridProperties: { frozenRowCount: 1, columnCount: HEADERS.length } } },
        { properties: { title: 'AutofillProfile', index: 1, gridProperties: { frozenRowCount: 1, columnCount: 2 } } },
      ],
    }),
  });
  const spreadsheetId = String(created.spreadsheetId);
  const appsSheetId = Number(created.sheets?.[0]?.properties?.sheetId ?? 0);
  const profileSheetId = Number(created.sheets?.[1]?.properties?.sheetId ?? 1);

  await apiFetch(SHEETS_API + '/' + encodeURIComponent(spreadsheetId) + '/values:batchUpdate', {
    method: 'POST',
    body: JSON.stringify({
      valueInputOption: 'RAW',
      data: [
        { range: "'Applications'!A1:U1", values: [HEADERS] },
        { range: "'AutofillProfile'!A1:B1", values: [['Field', 'Value']] },
      ],
    }),
  });

  await apiFetch(SHEETS_API + '/' + encodeURIComponent(spreadsheetId) + ':batchUpdate', {
    method: 'POST',
    body: JSON.stringify({
      requests: [
        {
          repeatCell: {
            range: { sheetId: appsSheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { backgroundColor: { red: 0.06, green: 0.46, blue: 0.43 }, textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true } } },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        },
        {
          repeatCell: {
            range: { sheetId: profileSheetId, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { backgroundColor: { red: 0.06, green: 0.46, blue: 0.43 }, textFormat: { foregroundColor: { red: 1, green: 1, blue: 1 }, bold: true } } },
            fields: 'userEnteredFormat(backgroundColor,textFormat)',
          },
        },
        {
          setBasicFilter: { filter: { range: { sheetId: appsSheetId, startRowIndex: 0, startColumnIndex: 0, endColumnIndex: HEADERS.length } } },
        },
      ],
    }),
  });

  return { spreadsheetId, applicationsTabName: 'Applications', profileTabName: 'AutofillProfile' };
}

async function ensureUserPersonalSheet() {
  const store = await getStorage(['jobvaultAccountSheets']);
  const accountSheets = store.jobvaultAccountSheets || {};
  const knownId = (userEmail && accountSheets[userEmail]) || config.spreadsheetId || '';

  if (knownId) {
    try {
      const meta = await apiFetch(
        SHEETS_API + '/' + encodeURIComponent(knownId) + '?fields=spreadsheetId,properties.title,sheets(properties(title))'
      );
      const titles = (meta.sheets || []).map((s) => s.properties?.title).filter(Boolean);
      config.spreadsheetId = meta.spreadsheetId;
      config.applicationsTabName = titles.find((t) => t.toLowerCase() === 'applications') || titles[0] || 'Applications';
      config.profileTabName = titles.find((t) => t.toLowerCase().includes('profile')) || 'AutofillProfile';
      await persistAccountSheet(config.spreadsheetId, meta.properties?.title || 'Personal Job Vault');
      return;
    } catch (_) {}
  }

  const q = encodeURIComponent("mimeType = 'application/vnd.google-apps.spreadsheet' and trashed = false");
  const list = await apiFetch(DRIVE_API + '?q=' + q + '&orderBy=modifiedTime%20desc&pageSize=10&fields=files(id,name)');
  const files = Array.isArray(list.files) ? list.files : [];
  const existing = files.find((f) => /job\\s*vault/i.test(f.name || '')) || files[0];

  if (existing?.id) {
    const meta = await apiFetch(
      SHEETS_API + '/' + encodeURIComponent(existing.id) + '?fields=spreadsheetId,properties.title,sheets(properties(title))'
    );
    const titles = (meta.sheets || []).map((s) => s.properties?.title).filter(Boolean);
    config.spreadsheetId = meta.spreadsheetId;
    config.applicationsTabName = titles.find((t) => t.toLowerCase() === 'applications') || titles[0] || 'Applications';
    config.profileTabName = titles.find((t) => t.toLowerCase().includes('profile')) || 'AutofillProfile';
    await persistAccountSheet(config.spreadsheetId, existing.name || 'Personal Job Vault');
    return;
  }

  $('accountLabel').textContent = 'Creating personal Google Sheet...';
  const created = await createPersonalVaultSheet('Personal Job Vault');
  config.spreadsheetId = created.spreadsheetId;
  config.applicationsTabName = created.applicationsTabName;
  config.profileTabName = created.profileTabName;
  await persistAccountSheet(config.spreadsheetId, 'Personal Job Vault');
}

async function persistAccountSheet(spreadsheetId, title) {
  const store = await getStorage(['jobvaultAccountSheets']);
  const accountSheets = store.jobvaultAccountSheets || {};
  if (userEmail) accountSheets[userEmail] = spreadsheetId;
  await setStorage({ jobvaultConfig: config, jobvaultAccountSheets: accountSheets });
  $('cfgSheetId').value = config.spreadsheetId || '';
  $('cfgAppsTab').value = config.applicationsTabName || 'Applications';
  $('cfgProfileTab').value = config.profileTabName || 'AutofillProfile';
  $('accountLabel').textContent = userEmail ? userEmail : title;
}

function getPaymentCountdown(row) {
  const status = String(row[13] || 'Studying');
  const pay = String(row[14] || 'Unpaid');
  const updatedAt = String(row[19] || '');
  const appliedAt = String(row[20] || '');
  if (pay === 'Paid' || status === 'Past Deadline - Needs Setup' || status === 'Paid & Confirmed' || status === 'Admit Card Ready' || status === 'Exam Done' || status === 'Expired') {
    return null;
  }
  if (status !== 'Applied - Payment Pending' && pay !== 'Pending' && !appliedAt) return null;
  const userId = String(row[16] || '').trim();
  const notes = String(row[18] || '');
  const hasProof =
    Boolean(userId) ||
    /^(?:Applicant Copy \\((?:Unpaid|Paid)\\)|Application Document|Admit Card):\\s*https:\\/\\/drive\\.google\\.com\\//im.test(notes);
  if (!appliedAt) return null;
  const parseApplied = (raw) => {
    const s = String(raw || '').trim();
    if (!s) return NaN;
    if (/(?:Z|[+-]\\d{2}:?\\d{2})$/i.test(s)) return new Date(s).getTime();
    const m = /^(\\d{4})-(\\d{2})-(\\d{2})(?:[T\\s]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(s);
    if (m) {
      return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4] || 0), Number(m[5] || 0), Number(m[6] || 0)) - 6 * 3600000;
    }
    return new Date(s).getTime();
  };
  const anchor = parseApplied(appliedAt);
  const upd = parseApplied(updatedAt);
  const likelyAutoStamp = !hasProof && !Number.isNaN(anchor) && !Number.isNaN(upd) && Math.abs(anchor - upd) <= 5000;
  if (likelyAutoStamp || Number.isNaN(anchor)) return null;
  const diffMs = anchor + PAYMENT_WINDOW_HOURS * 3600000 - Date.now();
  if (diffMs <= 0) return { label: '72h limit expired — check portal!', critical: true };
  const h = Math.floor(diffMs / 3600000);
  const m = Math.floor((diffMs % 3600000) / 60000);
  return { label: h + 'h ' + m + 'm left to pay', critical: h <= 12 };
}

function getDeadlineStatusBst(endDate, nowMs) {
  const m = /^(\\d{4}-\\d{2}-\\d{2})(?:[T\\s]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(String(endDate || '').trim());
  if (!m) return null;
  const parts = m[1].split('-');
  const ey = Number(parts[0]), em = Number(parts[1]), ed = Number(parts[2]);
  const endDayMs = Date.UTC(ey, em - 1, ed);
  const check = new Date(endDayMs);
  if (check.getUTCFullYear() !== ey || check.getUTCMonth() !== em - 1 || check.getUTCDate() !== ed) {
    return null;
  }
  const hasTime = m[2] !== undefined && m[3] !== undefined;
  if (hasTime) {
    const hh = Number(m[2]), mm = Number(m[3]), ss = m[4] !== undefined ? Number(m[4]) : 0;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return null;
    const targetMs = endDayMs + (hh * 3600 + mm * 60 + ss) * 1000 - 6 * 3600000;
    const diffMs = targetMs - nowMs;
    const h12 = hh % 12 === 0 ? 12 : hh % 12;
    const timeLabel = h12 + ':' + String(mm).padStart(2, '0') + ' ' + (hh >= 12 ? 'PM' : 'AM');
    const display = m[1] + ' · ' + timeLabel + ' BST';
    if (diffMs <= 0) return { expired: true, daysLeft: -1, shortLabel: 'closed', display, hasTime: true, hoursLeft: 0 };
    const totalMins = Math.ceil(diffMs / 60000);
    const hoursLeft = Math.floor(totalMins / 60);
    const minsLeft = totalMins % 60;
    if (hoursLeft < 1) return { expired: false, daysLeft: 0, shortLabel: totalMins + 'm', display, hasTime: true, hoursLeft };
    if (hoursLeft < 24) return { expired: false, daysLeft: 0, shortLabel: hoursLeft + 'h' + (minsLeft > 0 ? ' ' + minsLeft + 'm' : ''), display, hasTime: true, hoursLeft };
    const daysLeft = Math.floor(hoursLeft / 24);
    const remH = hoursLeft % 24;
    return { expired: false, daysLeft, shortLabel: daysLeft + 'd' + (remH > 0 ? ' ' + remH + 'h' : ''), display, hasTime: true, hoursLeft };
  }
  let todayStr;
  try {
    todayStr = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Dhaka',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date(nowMs));
  } catch {
    todayStr = new Date(nowMs + 6 * 3600000).toISOString().slice(0, 10);
  }
  const tm = /^(\\d{4})-(\\d{2})-(\\d{2})$/.exec(todayStr);
  if (!tm) return null;
  const todayDayMs = Date.UTC(Number(tm[1]), Number(tm[2]) - 1, Number(tm[3]));
  const daysLeft = Math.round((endDayMs - todayDayMs) / 86400000);
  return {
    expired: daysLeft < 0,
    daysLeft,
    shortLabel: daysLeft === 0 ? 'today' : daysLeft + 'd',
    display: m[1],
    hasTime: false,
    hoursLeft: daysLeft * 24,
  };
}

function assessCircularDeadlineBst(endDate, nowMs) {
  const raw = String(endDate || '').trim();
  const m = /^(\\d{4}-\\d{2}-\\d{2})(?:[T\\s]+(\\d{1,2}):(\\d{2})(?::(\\d{2}))?)?$/.exec(raw);
  if (!m) return { state: 'unknown', expired: false, over72h: false, badgeLabel: '', summary: '' };
  const parts = m[1].split('-');
  const ey = Number(parts[0]), em = Number(parts[1]), ed = Number(parts[2]);
  const endDayMs = Date.UTC(ey, em - 1, ed);
  const check = new Date(endDayMs);
  if (check.getUTCFullYear() !== ey || check.getUTCMonth() !== em - 1 || check.getUTCDate() !== ed) {
    return { state: 'unknown', expired: false, over72h: false, badgeLabel: '', summary: '' };
  }
  const hasTime = m[2] !== undefined && m[3] !== undefined;
  let deadlineMs;
  if (hasTime) {
    const hh = Number(m[2]), mm = Number(m[3]), ss = m[4] !== undefined ? Number(m[4]) : 0;
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) {
      return { state: 'unknown', expired: false, over72h: false, badgeLabel: '', summary: '' };
    }
    deadlineMs = endDayMs + (hh * 3600 + mm * 60 + ss) * 1000 - 6 * 3600000;
  } else {
    deadlineMs = endDayMs + (23 * 3600 + 59 * 60 + 59) * 1000 - 6 * 3600000;
  }
  const refNow = typeof nowMs === 'number' ? nowMs : Date.now();
  const elapsedMs = refNow - deadlineMs;
  if (elapsedMs <= 0) {
    return { state: 'active', expired: false, over72h: false, badgeLabel: '', summary: '' };
  }
  const elapsedHours = elapsedMs / 3600000;
  const elapsedDays = Math.floor(elapsedHours / 24);
  const remH = Math.floor(elapsedHours % 24);
  const elapsedLabel = elapsedDays >= 1 ? elapsedDays + 'd ' + remH + 'h ago' : Math.max(1, Math.floor(elapsedHours)) + 'h ago';
  if (elapsedHours > PAYMENT_WINDOW_HOURS) {
    return {
      state: 'over_72h',
      expired: true,
      over72h: true,
      badgeLabel: 'DATE & 72H OVER',
      summary: 'Deadline passed ' + elapsedLabel + ' (more than 72h ago). Save under "Past Deadline - Needs Setup" until User ID, Unpaid Copy & Password are set.',
    };
  }
  return {
    state: 'grace_72h',
    expired: true,
    over72h: false,
    badgeLabel: 'DEADLINE OVER',
    summary: 'Deadline passed ' + elapsedLabel + '. Cannot save in Studying — use Applied - Payment Pending or Needs Setup. (Exact 72h timer is confirmed from your Unpaid PDF.)',
  };
}

function syncExtDeadlineUi(autoSwitch) {
  const endInput = $('extEnd');
  const endLabel = $('extEndLabel');
  const hint = $('extEndHint');
  const statusSel = $('extStatus');
  if (!endInput || !statusSel) return assessCircularDeadlineBst('', Date.now());
  const dl = assessCircularDeadlineBst(endInput.value, Date.now());

  if (dl.expired) {
    endInput.classList.add('input-err');
    if (endLabel) endLabel.textContent = 'Deadline (BST) — ' + dl.badgeLabel;
    if (hint) {
      hint.textContent = dl.summary;
      hint.classList.remove('hidden');
    }
  } else {
    endInput.classList.remove('input-err');
    if (endLabel) endLabel.textContent = 'Deadline (BST)';
    if (hint) {
      hint.textContent = '';
      hint.classList.add('hidden');
    }
  }

  for (const opt of Array.from(statusSel.options)) {
    if (opt.value === 'Studying') {
      opt.disabled = dl.expired;
      opt.textContent = dl.expired ? 'Studying (deadline over)' : 'Studying';
    } else if (opt.value === 'Applied - Payment Pending') {
      opt.disabled = dl.over72h;
      opt.textContent = dl.over72h ? 'Applied - Payment Pending (72h+ since close)' : 'Applied - Payment Pending';
    }
  }

  if (autoSwitch) {
    if (dl.over72h && (statusSel.value === 'Studying' || statusSel.value === 'Applied - Payment Pending')) {
      statusSel.value = 'Past Deadline - Needs Setup';
    } else if (dl.expired && statusSel.value === 'Studying') {
      statusSel.value = 'Applied - Payment Pending';
    }
  }
  return dl;
}

function updateStatsAndAlerts() {
  let unpaid = 0;
  let keys = 0;
  const urgentItems = [];

  for (const item of loadedJobs) {
    const r = item.row;
    if (String(r[16] || '').trim() || String(r[17] || '').trim()) keys += 1;
    const pay = getPaymentCountdown(r);
    if (pay) {
      unpaid += 1;
      urgentItems.push({ text: (r[2] || 'Job') + ' — ' + pay.label, critical: pay.critical });
      continue;
    }
    const status = String(r[13] || 'Studying');
    const endDate = String(r[8] || '').trim();
    if (status === 'Studying' && endDate) {
      const dl = getDeadlineStatusBst(endDate, Date.now());
      if (dl && !dl.expired && dl.daysLeft <= 3) {
        urgentItems.push({
          text: (r[2] || 'Job') + ' — ' + (dl.shortLabel === 'today' ? 'closes today!' : 'closes in ' + dl.shortLabel),
          critical: dl.daysLeft <= 1,
        });
      }
    }
  }

  $('statTotal').textContent = String(loadedJobs.length);
  $('statUnpaid').textContent = String(unpaid);
  $('statKeys').textContent = String(keys);

  const badge = $('bellBadge');
  if (urgentItems.length > 0) {
    badge.textContent = String(urgentItems.length > 9 ? '9+' : urgentItems.length);
    badge.classList.remove('hidden');
  } else {
    badge.classList.add('hidden');
  }

  const banner = $('alertBanner');
  banner.textContent = '';
  if (!urgentItems.length) {
    banner.classList.add('hidden');
    return;
  }
  const hasCritical = urgentItems.some((x) => x.critical);
  banner.classList.toggle('warning', !hasCritical);
  banner.classList.remove('hidden');
  const title = document.createElement('strong');
  title.textContent = urgentItems.length + ' reminder(s): ';
  banner.appendChild(title);
  banner.appendChild(document.createTextNode(urgentItems.slice(0, 2).map((x) => x.text).join(' · ')));
}

function renderProfilePreview() {
  const box = $('profilePreview');
  box.textContent = '';
  const items = [
    ['Full Name', cachedProfile.fullName],
    ['Email', cachedProfile.email],
    ['Phone', cachedProfile.phone],
    ['NID', cachedProfile.nidNumber],
    ['DOB', cachedProfile.dateOfBirth],
  ].filter((pair) => pair[1]);

  if (!items.length) {
    box.textContent = 'No autofill profile loaded yet. Save your details in the JobVault web app and click Sync.';
    return;
  }
  for (const [label, value] of items) {
    const row = document.createElement('div');
    row.className = 'profile-row';
    const k = document.createElement('span');
    k.className = 'profile-key';
    k.textContent = label;
    const v = document.createElement('span');
    v.className = 'profile-val';
    v.textContent = value;
    row.appendChild(k);
    row.appendChild(v);
    box.appendChild(row);
  }
}

function fillExtractedForm(data, circularFallback) {
  const base = circularFallback || data || {};
  $('extOrg').value = data.organization || base.organization || '';
  $('extPost').value = data.postName || '';
  $('extGrade').value = data.grade || '';
  $('extVacancies').value = data.vacancies || (circularFallback ? '' : (base.vacancies || ''));
  $('extSalary').value = data.salary || '';
  $('extStart').value = data.startDate || base.startDate || '';
  $('extEnd').value = data.endDate || base.endDate || '';
  $('extQual').value = data.qualifications || '';
  $('extUrl').value = data.applyUrl || base.applyUrl || '';
  $('extFee').value = data.applicationFee || base.applicationFee || '';
  $('extRef').value = data.circularRef || base.circularRef || '';
  $('extAge').value = data.ageLimit || base.ageLimit || '';
  $('extNotes').value = data.admitCardHint || base.admitCardHint || '';
  syncExtDeadlineUi(true);
}

function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
    reader.onerror = () => reject(new Error('Could not read file.'));
    reader.readAsDataURL(file);
  });
}

async function loadJobs() {
  if (!config.spreadsheetId) return;
  const range = encodeURIComponent(escapeTab(config.applicationsTabName) + '!A2:U');
  const data = await apiFetch(SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range);
  const rows = Array.isArray(data.values) ? data.values : [];
  loadedJobs = rows.map((row, i) => ({ row, rowNumber: i + 2 })).filter((x) => x.row?.length);
  await setStorage({ jobvaultCachedJobs: loadedJobs.map((x) => x.row), jobvaultCachedJobsAt: Date.now() });

  const sel = $('jobSelect');
  const docSel = $('docJobSelect');
  const prevDocVal = docSel ? docSel.value : '';
  sel.textContent = '';
  if (docSel) docSel.textContent = '';

  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = loadedJobs.length ? 'Select a job application...' : 'No jobs saved yet';
  sel.appendChild(placeholder);

  if (docSel) {
    const dp = document.createElement('option');
    dp.value = '';
    dp.textContent = loadedJobs.length ? 'Select a job application...' : 'No jobs saved yet';
    docSel.appendChild(dp);
  }

  loadedJobs.forEach((item, idx) => {
    const pay = getPaymentCountdown(item.row);
    const label = (item.row[2] || 'Untitled') + ' — ' + (item.row[1] || '') + (pay ? ' [UNPAID]' : '');
    const opt = document.createElement('option');
    opt.value = String(idx);
    opt.textContent = label;
    sel.appendChild(opt);
    if (docSel) {
      const uidTag = String(item.row[16] || '').trim() ? ' [' + String(item.row[16]).trim().toUpperCase() + ']' : '';
      const dopt = document.createElement('option');
      dopt.value = String(idx);
      dopt.textContent = (item.row[2] || 'Untitled') + ' (' + (item.row[13] || 'Studying') + ')' + uidTag + (item.row[1] ? ' — ' + item.row[1] : '');
      docSel.appendChild(dopt);
    }
  });
  if (docSel && prevDocVal !== '' && Number(prevDocVal) < loadedJobs.length) {
    docSel.value = prevDocVal;
  }
  updateStatsAndAlerts();
}

function escapeDriveQueryValue(value) {
  return String(value || '').replace(/\\\\/g, '\\\\\\\\').replace(/'/g, "\\\\'");
}

function sanitizeDriveFolderName(title) {
  const cleaned = String(title || '')
    .replace(/[\\\\/:*?"<>|]/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || 'Job Application';
}

function sanitizeDriveFileName(name) {
  const cleaned = String(name || '')
    .replace(/[\\\\/:*?"<>|]/g, '_')
    .replace(/\\s+/g, '_')
    .replace(/_+/g, '_')
    .trim()
    .slice(0, 120);
  return cleaned || 'document.pdf';
}

function getFileExt(file) {
  const fromName = String(file?.name || '').split('.').pop().toLowerCase();
  if (fromName && /^[a-z0-9]{2,5}$/.test(fromName)) return fromName;
  if (file?.type === 'image/png') return 'png';
  if (file?.type === 'image/jpeg') return 'jpg';
  if (file?.type === 'image/webp') return 'webp';
  return 'pdf';
}

function buildDocFileName(docType, userId, file) {
  const ext = getFileExt(file);
  const tag = userId && userId.trim() ? '_' + userId.trim().toUpperCase() : '';
  if (docType === 'applicant_unpaid') return sanitizeDriveFileName('Applicant_Copy_UNPAID' + tag + '.' + ext);
  if (docType === 'applicant_paid') return sanitizeDriveFileName('Applicant_Copy_PAID' + tag + '.' + ext);
  if (docType === 'admit_card') return sanitizeDriveFileName('Admit_Card' + tag + '.' + ext);
  return sanitizeDriveFileName(file ? file.name : 'document.pdf');
}

const DOC_STOP_WORDS = new Set(['of', 'the', 'and', 'for', 'in', 'to', 'on', 'at', 'by', 'or', 'a', 'an', 'cum', 'cam', 'ও', 'এবং', 'অব', 'কাম', 'এর', 'সহ']);
const DOC_ORG_STOP_WORDS = new Set(['of', 'the', 'and', 'for', 'in', 'to', 'ministry', 'department', 'directorate', 'office', 'bangladesh', 'government', 'govt', 'gov', 'bd', 'head', 'dhaka', 'মন্ত্রণালয়', 'অধিদপ্তর', 'কার্যালয়', 'প্রধান', 'ঢাকা', 'বাংলাদেশ', 'এর', 'ও', 'এবং', 'অধীন', 'একটি']);
let docDuplicateAction = 'undecided';
let docUserIdChoice = 'pdf';

function normDocText(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\\[\\]().,:;/_-]+/g, ' ')
    .replace(/\\s+/g, ' ')
    .trim();
}

function docMeaningfulTokens(s, stopSet) {
  const sw = stopSet || DOC_STOP_WORDS;
  return normDocText(s)
    .split(' ')
    .filter((t) => t.length >= 2 && !sw.has(t));
}

function checkDocOrgMismatch(pdfOrgRaw, jobOrgRaw) {
  const pdfOrg = normDocText(pdfOrgRaw);
  const jobOrg = normDocText(jobOrgRaw);
  if (pdfOrg.length < 4 || jobOrg.length < 4) return false;
  if (pdfOrg.includes(jobOrg) || jobOrg.includes(pdfOrg)) return false;
  const pdfBn = /[\\u0980-\\u09FF]/.test(pdfOrg);
  const jobBn = /[\\u0980-\\u09FF]/.test(jobOrg);
  if (pdfBn !== jobBn) return false;
  const pTok = docMeaningfulTokens(pdfOrgRaw, DOC_ORG_STOP_WORDS);
  const jTok = docMeaningfulTokens(jobOrgRaw, DOC_ORG_STOP_WORDS);
  if (!pTok.length || !jTok.length) return false;
  const jSet = new Set(jTok);
  return !pTok.some((t) => jSet.has(t));
}

function parseDocLinksFromNotes(notes) {
  if (!notes) return [];
  const results = [];
  const seen = new Set();
  String(notes).split(/\\r?\\n/).forEach((rawLine) => {
    const line = rawLine.trim();
    const m = line.match(/https:\\/\\/drive\\.google\\.com\\/[^\\s]+/i);
    if (!m) return;
    const url = m[0].replace(/[),.;]+$/, '');
    if (seen.has(url)) return;
    seen.add(url);
    const low = line.toLowerCase();
    if (low.startsWith('drive folder:') || url.includes('/folders/')) results.push({ label: 'Drive folder', url, kind: 'folder' });
    else if (low.startsWith('admit card:')) results.push({ label: 'Admit Card', url, kind: 'admit' });
    else if (low.startsWith('applicant copy (paid):')) results.push({ label: 'Paid Copy', url, kind: 'paid' });
    else if (low.startsWith('applicant copy (unpaid):')) results.push({ label: 'Unpaid Copy', url, kind: 'unpaid' });
    else results.push({ label: 'Drive PDF', url, kind: 'file' });
  });
  return results;
}

function findExistingDocForType(notes, docType) {
  const links = parseDocLinksFromNotes(notes);
  if (docType === 'applicant_unpaid') return links.find((l) => l.kind === 'unpaid') || null;
  if (docType === 'applicant_paid') return links.find((l) => l.kind === 'paid') || null;
  if (docType === 'admit_card') return links.find((l) => l.kind === 'admit') || null;
  return null;
}

function extractDriveFileId(url) {
  if (!url) return null;
  const m = String(url).match(/\\/file\\/d\\/([a-zA-Z0-9_-]{10,})/);
  if (m && m[1]) return m[1];
  try {
    const parsed = new URL(url);
    const id = parsed.searchParams.get('id');
    if (id && /^[a-zA-Z0-9_-]{10,}$/.test(id)) return id;
  } catch (_) {}
  return null;
}

async function trashDriveFile(fileId) {
  if (!fileId) return false;
  try {
    const res = await fetch(DRIVE_API + '/' + encodeURIComponent(fileId), {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + accessToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ trashed: true }),
    });
    return res.ok || res.status === 404;
  } catch (_) {
    return false;
  }
}

function computeDocPostMatch(ext, jobPostName) {
  const jobPost = normDocText(jobPostName);
  const candidates = ext
    ? [ext.postName, ext.postNameEnglish, ext.postNameBangla]
        .map((raw) => ({ raw: String(raw || '').trim(), norm: normDocText(raw) }))
        .filter((item) => item.norm.length > 0)
    : [];
  if (!candidates.length || !jobPost) {
    return { score: 0, level: 'unknown', bestPdfLabel: candidates[0]?.raw || '' };
  }
  const jobTokens = docMeaningfulTokens(jobPostName);
  let bestScore = 0;
  let bestPdfLabel = candidates[0].raw;
  candidates.forEach((item) => {
    let cs = 0;
    if (jobPost === item.norm) {
      cs = 100;
    } else if (Math.min(jobPost.length, item.norm.length) >= 4 && (jobPost.includes(item.norm) || item.norm.includes(jobPost))) {
      const ratio = Math.min(jobPost.length, item.norm.length) / Math.max(jobPost.length, item.norm.length);
      cs = ratio >= 0.6 ? 80 : 65;
    } else {
      const pdfTokens = docMeaningfulTokens(item.raw);
      if (pdfTokens.length > 0 && jobTokens.length > 0) {
        const jobSet = new Set(jobTokens);
        const hits = pdfTokens.filter((t) => jobSet.has(t)).length;
        if (hits > 0) {
          const recall = hits / pdfTokens.length;
          const precision = hits / jobTokens.length;
          cs = Math.round(((recall + precision) / 2) * 58);
        }
      }
    }
    if (cs > bestScore) {
      bestScore = cs;
      bestPdfLabel = item.raw;
    }
  });
  const level = bestScore >= 65 ? 'match' : bestScore >= 35 ? 'partial' : 'mismatch';
  return { score: bestScore, level, bestPdfLabel };
}

function findBestJobIndexForDoc(ext) {
  if (!loadedJobs.length || !ext) return -1;
  const targetUid = String(ext.userId || '').trim().toUpperCase();
  const extOrg = normDocText(ext.organization);

  let bestIdx = -1;
  let bestScore = 0;

  loadedJobs.forEach((item, idx) => {
    const r = item.row || [];
    const status = String(r[13] || 'Studying');
    if (status === 'Expired') return;
    let score = 0;
    const jobOrg = normDocText(r[1]);
    const jobUid = String(r[16] || '').trim().toUpperCase();
    const uidMatched = Boolean(targetUid && jobUid && jobUid === targetUid);
    const nameMatch = computeDocPostMatch(ext, r[2]);

    // Never auto-match solely on organization or status without real identity evidence
    if (!uidMatched && nameMatch.score < 35) return;

    if (uidMatched) score += 200;
    // Add best post-name score exactly once (no double-counting)
    score += nameMatch.score;

    if (extOrg && jobOrg && Math.min(extOrg.length, jobOrg.length) >= 4 && (jobOrg.includes(extOrg) || extOrg.includes(jobOrg))) {
      score += 25;
    }
    if (ext.documentType === 'applicant_unpaid' && status === 'Studying') score += 15;
    else if (ext.documentType === 'applicant_paid' && status === 'Applied - Payment Pending') score += 15;
    else if (ext.documentType === 'admit_card' && (status === 'Paid & Confirmed' || status === 'Applied - Payment Pending')) score += 15;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });

  return bestIdx;
}

function isPaidOrBeyondStage(status, paymentStatus) {
  return paymentStatus === 'Paid' || status === 'Paid & Confirmed' || status === 'Admit Card Ready' || status === 'Exam Done';
}

function normalizePasswordValue(raw) {
  const trimmed = String(raw || '').trim();
  return /^(n\\/?a|none|-+)$/i.test(trimmed) ? '' : trimmed;
}

function getStageRank(status) {
  if (status === 'Studying') return 0;
  if (status === 'Past Deadline - Needs Setup') return 0.5;
  if (status === 'Applied - Payment Pending') return 1;
  if (status === 'Paid & Confirmed') return 2;
  if (status === 'Admit Card Ready') return 3;
  if (status === 'Exam Done') return 4;
  if (status === 'Expired') return -1;
  return 0;
}

function stripDocNotes(existingNotes, prefixes) {
  const removeSet = new Set((prefixes || []).map((p) => String(p || '').trim().toLowerCase()).filter(Boolean));
  if (!removeSet.size) return String(existingNotes || '');
  return String(existingNotes || '')
    .split(/\\r?\\n/)
    .map((l) => l.trim())
    .filter((line) => {
      if (!line) return false;
      const lower = line.toLowerCase();
      for (const p of removeSet) {
        if (lower.startsWith(p + ':')) return false;
      }
      return true;
    })
    .join('\\n');
}

function analyzeKeyRollback(prevRow, nextStatus) {
  if (!prevRow) return null;
  const fromStatus = String(prevRow[13] || 'Studying');
  if (fromStatus === nextStatus) return null;
  const fromRank = getStageRank(fromStatus);
  const toRank = getStageRank(nextStatus);
  const isBackward = fromRank >= 1 && toRank >= 0 && toRank < fromRank;
  const isArchivingApplied = fromRank >= 1 && nextStatus === 'Expired';
  if (!isBackward && !isArchivingApplied) return null;

  const fileLinks = parseDocLinksFromNotes(prevRow[18] || '').filter((l) => l.kind !== 'folder');
  let docsToTrash = [];
  let prefixes = [];
  let clearsUserId = false;
  let clearsPassword = false;
  let clearsTxId = false;
  let clearsAppliedAt = false;

  if (nextStatus === 'Studying' || nextStatus === 'Expired') {
    docsToTrash = fileLinks;
    prefixes = ['Applicant Copy (Unpaid)', 'Applicant Copy (Paid)', 'Admit Card', 'Application Document', 'Fee Deadline', 'Payment SMS', 'Exam Info'];
    clearsUserId = Boolean(String(prevRow[16] || '').trim());
    clearsPassword = Boolean(String(prevRow[17] || '').trim());
    clearsTxId = Boolean(String(prevRow[15] || '').trim());
    clearsAppliedAt = Boolean(String(prevRow[20] || '').trim());
  } else if (nextStatus === 'Applied - Payment Pending' || nextStatus === 'Past Deadline - Needs Setup') {
    docsToTrash = fileLinks.filter((l) => l.kind === 'paid' || l.kind === 'admit');
    prefixes = ['Applicant Copy (Paid)', 'Admit Card', 'Exam Info'];
    clearsPassword = Boolean(String(prevRow[17] || '').trim());
    clearsTxId = Boolean(String(prevRow[15] || '').trim());
  } else if (nextStatus === 'Paid & Confirmed') {
    docsToTrash = fileLinks.filter((l) => l.kind === 'admit');
    prefixes = ['Admit Card', 'Exam Info'];
  }

  const consequences = [];
  if (docsToTrash.length) {
    consequences.push('Moves ' + docsToTrash.length + ' PDF(s) (' + docsToTrash.map((d) => d.label).join(', ') + ') to Google Drive Trash and unlinks them.');
  }
  if (clearsUserId) consequences.push('Clears saved User ID "' + String(prevRow[16]).trim() + '".');
  if (clearsTxId) consequences.push('Clears saved Payment Ref / TxID "' + String(prevRow[15]).trim() + '".');
  if (clearsPassword) consequences.push('Clears saved post-payment Password / Key.');
  if (clearsAppliedAt) consequences.push('Clears Applied Timestamp (stops/resets 72h alert timer).');
  if (!consequences.length) consequences.push('Moves this application backward from "' + fromStatus + '" to "' + nextStatus + '".');

  return {
    fromStatus,
    toStatus: nextStatus,
    docsToTrash,
    prefixes,
    clearsUserId,
    clearsPassword,
    clearsTxId,
    clearsAppliedAt,
    consequences,
  };
}

function syncKeyRollbackUi() {
  const idx = $('jobSelect').value;
  const item = idx !== '' ? loadedJobs[Number(idx)] : null;
  const box = $('keyRollbackBox');
  const title = $('keyRollbackTitle');
  const list = $('keyRollbackList');
  const btn = $('updateKeyBtn');
  if (!item) {
    box.classList.add('hidden');
    btn.textContent = 'Save Payment & Credentials';
    btn.disabled = false;
    return null;
  }
  const impact = analyzeKeyRollback(item.row, $('keyStatus').value);
  if (!impact) {
    box.classList.add('hidden');
    $('keyRollbackAck').checked = false;
    $('keyRollbackWord').value = '';
    btn.textContent = 'Save Payment & Credentials';
    btn.disabled = false;
    return null;
  }
  title.textContent = 'Super-Admin Rollback Guard: ' + impact.fromStatus + ' → ' + impact.toStatus;
  list.textContent = '';
  impact.consequences.forEach((line) => {
    const li = document.createElement('li');
    li.textContent = line;
    list.appendChild(li);
  });
  box.classList.remove('hidden');
  const ready = $('keyRollbackAck').checked && $('keyRollbackWord').value.trim().toUpperCase() === 'ROLLBACK';
  btn.disabled = !ready;
  btn.textContent = impact.docsToTrash.length ? 'Trash PDFs & Confirm Rollback' : 'Confirm Rollback';
  return impact;
}

function syncDocPasswordUi() {
  const nextStatus = $('docNextStatus').value;
  const nextPayment = $('docNextPayment').value;
  const isNeedsSetup = nextStatus === 'Past Deadline - Needs Setup';
  const paidStage = isPaidOrBeyondStage(nextStatus, nextPayment);
  const wrap = $('docPasswordWrap');
  const label = $('docPasswordLabel');
  const input = $('docPassword');
  const hint = $('docPasswordHint');
  const pwd = normalizePasswordValue(input.value);
  if (paidStage || isNeedsSetup || pwd) {
    wrap.classList.remove('hidden');
  } else {
    wrap.classList.add('hidden');
  }
  if (label) {
    label.textContent = isNeedsSetup
      ? 'Password / Key (optional — marks Paid & Confirmed)'
      : 'Password / Key * (required for Paid)';
  }
  const missingPwd = paidStage && !pwd;
  const earlyPwd = !paidStage && !isNeedsSetup && Boolean(pwd);
  input.classList.toggle('input-err', missingPwd || earlyPwd);
  hint.classList.remove('error', 'muted', 'hidden');
  if (isNeedsSetup && pwd) {
    hint.textContent = 'Password entered — will automatically save as Paid & Confirmed.';
    hint.classList.add('muted');
  } else if (missingPwd) {
    hint.textContent = 'You only get the password after payment — enter it before moving to Paid / Admit Card.';
    hint.classList.add('error');
  } else if (earlyPwd) {
    hint.textContent = 'Password cannot be saved before payment. Mark Paid first or clear it.';
    hint.classList.add('error');
  } else {
    hint.classList.add('hidden');
  }
}

function syncKeyPasswordUi() {
  const nextStatus = $('keyStatus').value;
  const nextPayment = $('keyPayment').value;
  const isNeedsSetup = nextStatus === 'Past Deadline - Needs Setup';
  const paidStage = isPaidOrBeyondStage(nextStatus, nextPayment);
  const input = $('keyPassword');
  const label = $('keyPasswordLabel');
  const hint = $('keyPasswordHint');
  const raw = input.value;
  const pwd = normalizePasswordValue(raw);
  const lockInput = !paidStage && !isNeedsSetup && !raw.trim();

  input.disabled = lockInput;
  input.placeholder = isNeedsSetup
    ? 'Enter password to mark Paid'
    : paidStage
      ? 'Required — post-payment password'
      : 'Issued only after payment';
  label.textContent = isNeedsSetup
    ? 'Password / Key (marks Paid if set)'
    : paidStage
      ? 'Password / Key * (Paid)'
      : 'Password / Key (after paid)';

  const missingPwd = paidStage && !pwd;
  const earlyPwd = !paidStage && !isNeedsSetup && Boolean(pwd);
  input.classList.toggle('input-err', !lockInput && (missingPwd || earlyPwd));

  hint.classList.remove('error', 'muted', 'hidden');
  if (isNeedsSetup && pwd) {
    hint.textContent = 'Will automatically promote to Paid & Confirmed when saved.';
    hint.classList.add('muted');
  } else if (isNeedsSetup) {
    hint.textContent = 'Leave blank to stay in Needs Setup until you have the password.';
    hint.classList.add('muted');
  } else if (!paidStage && !earlyPwd) {
    hint.textContent = 'Password unlocks once status/payment is marked Paid.';
    hint.classList.add('muted');
  } else if (missingPwd) {
    hint.textContent = 'Password / Key is required before moving to Paid / next steps.';
    hint.classList.add('error');
  } else if (earlyPwd) {
    hint.textContent = 'Remove password or mark status as Paid first.';
    hint.classList.add('error');
  } else {
    hint.classList.add('hidden');
  }
}

function evaluateDocValidation() {
  const idxVal = $('docJobSelect').value;
  const selectedIdx = idxVal !== '' ? Number(idxVal) : -1;
  const item = selectedIdx >= 0 ? loadedJobs[selectedIdx] : null;
  const userId = $('docUserId').value.trim().toUpperCase();
  const extractedUid = String(extractedDocInfo?.userId || '').trim().toUpperCase();
  const appliedAt = $('docAppliedAt').value.trim();
  const nextStatus = $('docNextStatus').value;
  const nextPayment = $('docNextPayment').value;
  const docPwd = normalizePasswordValue($('docPassword').value);
  const isNeedsSetup = nextStatus === 'Past Deadline - Needs Setup';
  const isPaidStage = isPaidOrBeyondStage(nextStatus, nextPayment);
  const missingPaidPassword = isPaidStage && !docPwd;
  const earlyPassword = !isPaidStage && !isNeedsSetup && Boolean(docPwd);
  const stagePaymentConflict =
    ((nextStatus === 'Paid & Confirmed' || nextStatus === 'Admit Card Ready') && nextPayment !== 'Paid') ||
    (nextStatus === 'Applied - Payment Pending' && nextPayment === 'Paid');

  const bestIdx = extractedDocInfo ? findBestJobIndexForDoc(extractedDocInfo) : -1;
  const suggestedIdx = bestIdx >= 0 && bestIdx !== selectedIdx ? bestIdx : -1;

  const dupIdx = userId
    ? loadedJobs.findIndex((j, idx) => idx !== selectedIdx && String(j.row?.[16] || '').trim().toUpperCase() === userId)
    : -1;
  const dupItem = dupIdx >= 0 ? loadedJobs[dupIdx] : null;

  const existingRowUid = item ? String(item.row?.[16] || '').trim().toUpperCase() : '';
  const postMatch = item ? computeDocPostMatch(extractedDocInfo, item.row?.[2] || '') : { score: 0, level: 'unknown', bestPdfLabel: '' };
  const isSamePost = postMatch.level === 'match' || postMatch.level === 'partial';
  const hasUidCorrection = Boolean(item && isSamePost && existingRowUid && extractedUid && existingRowUid !== extractedUid);
  const rowUidConflict = Boolean(item && !hasUidCorrection && userId && existingRowUid && existingRowUid !== userId);
  const rowUidMatched = Boolean(item && userId && existingRowUid && existingRowUid === userId);
  const pdfUidDiffers = Boolean(!hasUidCorrection && extractedUid && userId && extractedUid !== userId);
  const orgMismatch = Boolean(item && extractedDocInfo?.organization && item.row?.[1] && checkDocOrgMismatch(extractedDocInfo.organization, item.row[1]));

  const storedLinks = item ? parseDocLinksFromNotes(item.row?.[18] || '') : [];
  const existingSameDoc = item ? findExistingDocForType(item.row?.[18] || '', selectedDocType) : null;
  const hasHigherDoc = Boolean(selectedDocType === 'applicant_unpaid' && storedLinks.some((l) => l.kind === 'paid' || l.kind === 'admit'));

  const currStatus = item ? String(item.row?.[13] || 'Studying') : '';
  const isBackwardDowngrade = Boolean(item && getStageRank(currStatus) >= 1 && getStageRank(nextStatus) >= 0 && getStageRank(nextStatus) < getStageRank(currStatus));
  const stageWarning = Boolean(
    item && selectedDocType === 'applicant_unpaid' && (hasHigherDoc || currStatus === 'Paid & Confirmed' || currStatus === 'Admit Card Ready' || currStatus === 'Exam Done')
  );
  const studyingJump = Boolean(item && currStatus === 'Studying' && (selectedDocType === 'applicant_paid' || selectedDocType === 'admit_card'));

  const tsMs = appliedAt ? new Date(appliedAt).getTime() : NaN;
  const timestampInvalid = Boolean(appliedAt && Number.isNaN(tsMs));
  const paymentExpired = Boolean(selectedDocType === 'applicant_unpaid' && !Number.isNaN(tsMs) && Date.now() - tsMs > 72 * 60 * 60 * 1000);
  const isPostMismatch = postMatch.level === 'mismatch';
  const isDuplicateDoc = Boolean(existingSameDoc);
  const isCorrectingUid = Boolean(hasUidCorrection && docUserIdChoice === 'pdf' && userId && userId !== existingRowUid);

  return {
    item,
    selectedIdx,
    suggestedIdx,
    userId,
    extractedUid,
    docPwd,
    isPaidStage,
    missingPaidPassword,
    earlyPassword,
    stagePaymentConflict,
    isBackwardDowngrade,
    dupIdx,
    dupItem,
    existingRowUid,
    hasUidCorrection,
    isCorrectingUid,
    rowUidConflict,
    rowUidMatched,
    pdfUidDiffers,
    orgMismatch,
    postMatch,
    isPostMismatch,
    storedLinks,
    existingSameDoc,
    isDuplicateDoc,
    hasHigherDoc,
    currStatus,
    stageWarning,
    studyingJump,
    timestampInvalid,
    paymentExpired,
  };
}

function renderDocValidation() {
  const storedBox = $('docStoredBox');
  const box = $('docValidationBox');
  const list = $('docValidationList');
  const actionRow = $('docActionRow');
  const overrideWrap = $('docOverrideWrap');
  const overrideCheck = $('docOverrideCheck');
  const overrideLabel = $('docOverrideLabel');
  const saveBtn = $('saveDocBtn');
  syncDocPasswordUi();
  const v = evaluateDocValidation();

  storedBox.textContent = '';
  if (v.item && v.storedLinks.length) {
    const title = document.createElement('span');
    title.textContent = 'Stored: ';
    title.style.fontWeight = '700';
    storedBox.appendChild(title);
    v.storedLinks.forEach((lk) => {
      const a = document.createElement('button');
      a.type = 'button';
      a.className = 'doc-stored-tag' + (v.existingSameDoc && v.existingSameDoc.url === lk.url ? ' dup' : '');
      a.textContent = lk.label + (v.existingSameDoc && v.existingSameDoc.url === lk.url ? ' (same)' : '');
      a.addEventListener('click', () => chrome.tabs.create({ url: lk.url }));
      storedBox.appendChild(a);
    });
    storedBox.classList.remove('hidden');
  } else {
    storedBox.classList.add('hidden');
  }

  list.textContent = '';
  actionRow.textContent = '';
  actionRow.classList.add('hidden');
  overrideWrap.classList.add('hidden');

  if (!v.item && !v.timestampInvalid) {
    box.classList.add('hidden');
    overrideCheck.checked = false;
    saveBtn.disabled = false;
    saveBtn.textContent = 'Save to Drive & Update Job';
    return v;
  }

  const lines = [];
  if (v.isPostMismatch) {
    lines.push('Wrong PDF for this job — PDF "' + v.postMatch.bestPdfLabel + '" vs Ledger "' + (v.item.row[2] || '') + '".');
  } else if (v.postMatch.level === 'match') {
    lines.push('Post name matches Ledger: ' + (v.item.row[2] || ''));
  } else if (v.postMatch.level === 'partial') {
    lines.push('Partial post match: PDF "' + v.postMatch.bestPdfLabel + '" vs Ledger "' + (v.item.row[2] || '') + '".');
  }

  if (v.isDuplicateDoc) {
    lines.push(v.existingSameDoc.label + ' is already saved for this job. Choose whether to keep the existing PDF or replace it.');
  }
  if (v.dupItem) {
    lines.push('User ID ' + v.userId + ' is already saved on "' + (v.dupItem.row[2] || 'another application') + '". Two jobs cannot share one User ID.');
  }
  if (v.hasUidCorrection) {
    lines.push('Same post — Ledger has User ID ' + v.existingRowUid + ', but PDF shows ' + v.extractedUid + '. Update from PDF if entered wrong earlier.');
  } else if (v.rowUidConflict) {
    lines.push('Selected row already has User ID ' + v.existingRowUid + ' (will be replaced by ' + v.userId + ').');
  } else if (v.rowUidMatched) {
    lines.push('User ID ' + v.userId + ' matches this Ledger row.');
  } else if (v.userId && !v.dupItem) {
    lines.push('User ID ' + v.userId + ' is unique across your Ledger.');
  }
  if (v.pdfUidDiffers) {
    lines.push('Entered User ID ' + v.userId + ' differs from PDF ' + v.extractedUid + '.');
  }
  if (v.orgMismatch) {
    lines.push('Organization differs — PDF "' + extractedDocInfo.organization + '" vs Ledger "' + (v.item.row[1] || '') + '".');
  }
  if (v.stageWarning) {
    lines.push(v.hasHigherDoc ? 'Paid Copy or Admit Card is already saved — an Unpaid copy is usually unnecessary.' : 'This row is already "' + v.currStatus + '".');
  }
  if (v.studyingJump) {
    lines.push('Job is still "Studying" and will jump directly to "' + $('docNextStatus').value + '".');
  }
  if (v.paymentExpired) {
    lines.push('72-hour payment window may already be overdue based on timestamp.');
  }
  if (v.isBackwardDowngrade) {
    lines.push('Cannot roll back from "' + v.currStatus + '" to "' + $('docNextStatus').value + '" inside the upload box. Use Payment & admit-card keys (Super-Admin Rollback Guard).');
  }
  if (v.stagePaymentConflict) {
    lines.push('Status and Payment do not match — Paid & Confirmed / Admit Card Ready requires Payment = Paid, and Applied - Payment Pending cannot be Paid.');
  }
  if (v.missingPaidPassword) {
    lines.push('Password / Key is required before moving to "' + $('docNextStatus').value + '" (Paid). Enter the post-payment password above.');
  }
  if (v.earlyPassword) {
    lines.push('Password / Key cannot be saved before payment is completed. Mark status as Paid first or clear it.');
  }
  if (v.timestampInvalid) {
    lines.push('Invalid timestamp format (use ISO e.g. 2026-12-23T15:09:48+06:00).');
  }

  lines.forEach((text) => {
    const li = document.createElement('li');
    li.textContent = text;
    list.appendChild(li);
  });

  if (v.isPostMismatch && v.suggestedIdx >= 0) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'doc-mini-btn primary';
    sw.textContent = 'Switch to "' + (loadedJobs[v.suggestedIdx].row[2] || 'Matching job') + '"';
    sw.addEventListener('click', () => {
      $('docJobSelect').value = String(v.suggestedIdx);
      docDuplicateAction = 'undecided';
      overrideCheck.checked = false;
      const stage = suggestDocStage(selectedDocType, loadedJobs[v.suggestedIdx].row);
      $('docNextStatus').value = stage.status;
      $('docNextPayment').value = stage.payment;
      $('docPassword').value = loadedJobs[v.suggestedIdx].row?.[17] || '';
      if (extractedDocInfo?.userId) { $('docUserId').value = extractedDocInfo.userId; docUserIdChoice = 'pdf'; }
      updateDocPathPreview();
      renderDocValidation();
    });
    actionRow.appendChild(sw);
    actionRow.classList.remove('hidden');
  }

  if (v.dupItem && v.dupIdx >= 0 && String(v.dupItem.row?.[13] || '') !== 'Expired') {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'doc-mini-btn primary';
    sw.textContent = 'Switch to "' + (v.dupItem.row[2] || 'That row') + '"';
    sw.addEventListener('click', () => {
      $('docJobSelect').value = String(v.dupIdx);
      docDuplicateAction = 'undecided';
      overrideCheck.checked = false;
      updateDocPathPreview();
      renderDocValidation();
    });
    actionRow.appendChild(sw);
    actionRow.classList.remove('hidden');
  }

  if (v.isDuplicateDoc) {
    const keepBtn = document.createElement('button');
    keepBtn.type = 'button';
    keepBtn.className = 'doc-mini-btn';
    keepBtn.textContent = 'Keep existing (cancel)';
    keepBtn.addEventListener('click', resetDocUploader);

    const repBtn = document.createElement('button');
    repBtn.type = 'button';
    repBtn.className = 'doc-mini-btn' + (docDuplicateAction === 'replace' ? ' warn-active' : '');
    repBtn.textContent = docDuplicateAction === 'replace' ? 'Will replace old PDF' : 'Replace with new PDF';
    repBtn.addEventListener('click', () => {
      docDuplicateAction = 'replace';
      renderDocValidation();
    });
    actionRow.appendChild(keepBtn);
    actionRow.appendChild(repBtn);
    actionRow.classList.remove('hidden');
  }

  if (v.hasUidCorrection) {
    const pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.className = 'doc-mini-btn' + (docUserIdChoice === 'pdf' ? ' sky-active' : '');
    pdfBtn.textContent = 'Use PDF ID (' + v.extractedUid + ')';
    pdfBtn.addEventListener('click', () => {
      docUserIdChoice = 'pdf';
      $('docUserId').value = v.extractedUid;
      updateDocPathPreview();
      renderDocValidation();
    });

    const oldBtn = document.createElement('button');
    oldBtn.type = 'button';
    oldBtn.className = 'doc-mini-btn';
    oldBtn.textContent = 'Keep Ledger ID (' + v.existingRowUid + ')';
    oldBtn.addEventListener('click', () => {
      docUserIdChoice = 'ledger';
      $('docUserId').value = v.existingRowUid;
      updateDocPathPreview();
      renderDocValidation();
    });
    actionRow.appendChild(pdfBtn);
    actionRow.appendChild(oldBtn);
    actionRow.classList.remove('hidden');
  }

  if (!lines.length) {
    box.classList.add('hidden');
  } else {
    box.classList.remove('hidden', 'ok', 'info', 'warn', 'err');
    if (v.isPostMismatch || v.dupItem || v.rowUidConflict || v.timestampInvalid || v.missingPaidPassword || v.earlyPassword || v.stagePaymentConflict || v.isBackwardDowngrade) box.classList.add('err');
    else if (v.isDuplicateDoc || v.stageWarning || v.orgMismatch || v.paymentExpired || v.postMatch.level === 'partial' || v.pdfUidDiffers) box.classList.add('warn');
    else if (v.hasUidCorrection || v.studyingJump) box.classList.add('info');
    else box.classList.add('ok');
  }

  const showMismatchOverride = v.isPostMismatch && v.suggestedIdx < 0;
  if (showMismatchOverride) {
    overrideLabel.textContent = 'I confirm this PDF belongs to "' + (v.item.row[2] || 'this job') + '" (different title/language).';
    overrideWrap.classList.remove('hidden');
  } else if (v.rowUidConflict) {
    overrideLabel.textContent = 'I verified this User ID change and want to update the Ledger row.';
    overrideWrap.classList.remove('hidden');
  } else {
    overrideCheck.checked = false;
  }

  const blockedWrong = v.isPostMismatch && (v.suggestedIdx >= 0 || !overrideCheck.checked);
  const blockedDup = v.isDuplicateDoc && docDuplicateAction !== 'replace';
  const blockedUid = Boolean(v.dupItem);
  const blockedConflict = v.rowUidConflict && !overrideCheck.checked;

  saveBtn.disabled = v.timestampInvalid || v.missingPaidPassword || v.earlyPassword || v.stagePaymentConflict || v.isBackwardDowngrade || blockedWrong || blockedDup || blockedUid || blockedConflict;
  if (v.isDuplicateDoc && docDuplicateAction === 'replace') saveBtn.textContent = 'Replace PDF & Update Job';
  else if (v.isCorrectingUid) saveBtn.textContent = 'Save & Correct User ID';
  else saveBtn.textContent = 'Save to Drive & Update Job';
  return v;
}

function suggestDocStage(docType, row) {
  const currStatus = String(row?.[13] || 'Studying');
  const currPay = String(row?.[14] || 'Unpaid');
  if (docType === 'admit_card') return { status: 'Admit Card Ready', payment: 'Paid' };
  if (docType === 'applicant_paid') {
    return { status: currStatus === 'Admit Card Ready' ? 'Admit Card Ready' : 'Paid & Confirmed', payment: 'Paid' };
  }
  if (docType === 'applicant_unpaid') {
    if (currStatus === 'Past Deadline - Needs Setup') {
      return { status: 'Past Deadline - Needs Setup', payment: 'Unpaid' };
    }
    if (currStatus === 'Paid & Confirmed' || currStatus === 'Admit Card Ready' || currStatus === 'Exam Done') {
      return { status: currStatus, payment: currPay };
    }
    return { status: 'Applied - Payment Pending', payment: 'Pending' };
  }
  return { status: currStatus === 'Studying' ? 'Applied - Payment Pending' : currStatus, payment: currPay === 'Unpaid' ? 'Pending' : currPay };
}

function formatPaymentSmsForSheet(raw) {
  return String(raw || '')
    .split(/\\r?\\n|\\s*\\|\\s*/)
    .map((s) => s.replace(/\\s+/g, ' ').trim())
    .filter(Boolean)
    .join(' | ');
}

const KNOWN_EXT_NOTE_PREFIXES = new Set([
  'drive folder',
  'applicant copy (unpaid)',
  'applicant copy (paid)',
  'admit card',
  'application document',
  'fee deadline',
  'payment sms',
  'exam info',
  'user id corrected',
]);

function getExtNotePrefix(line) {
  const idx = line.indexOf(':');
  if (idx <= 0) return null;
  const cand = line.slice(0, idx).trim().toLowerCase();
  return KNOWN_EXT_NOTE_PREFIXES.has(cand) ? cand : null;
}

function mergeDriveNotes(existingNotes, updates) {
  const existingLines = String(existingNotes || '').split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
  const validUpdates = updates
    .map((u) => {
      const prefix = String(u.prefix || '').trim();
      const rawVal = String(u.value || '').trim();
      const value = prefix.toLowerCase() === 'payment sms' ? formatPaymentSmsForSheet(rawVal) : rawVal;
      return { prefix, value };
    })
    .filter((u) => u.prefix && u.value);
  const prefixes = new Set(validUpdates.map((u) => u.prefix.toLowerCase()));
  const kept = [];
  let skipPaymentCont = false;
  for (const line of existingLines) {
    const matched = getExtNotePrefix(line);
    if (matched) {
      if (prefixes.has(matched)) {
        skipPaymentCont = matched === 'payment sms';
        continue;
      }
      skipPaymentCont = false;
      kept.push(line);
      continue;
    }
    if (skipPaymentCont) {
      if (/^https:\\/\\/drive\\.google\\.com\\//i.test(line)) {
        skipPaymentCont = false;
        kept.push(line);
      }
      continue;
    }
    const low = line.toLowerCase();
    let drop = false;
    for (const p of prefixes) {
      if (low.startsWith(p + ':')) { drop = true; break; }
    }
    if (!drop) kept.push(line);
  }
  return [...kept, ...validUpdates.map((u) => u.prefix + ': ' + u.value)].join('\\n');
}

async function findOrCreateDriveFolder(folderName, parentId) {
  const esc = escapeDriveQueryValue(folderName);
  const parentFilter = parentId ? " and '" + escapeDriveQueryValue(parentId) + "' in parents" : '';
  const query = "mimeType = 'application/vnd.google-apps.folder' and name = '" + esc + "' and trashed = false" + parentFilter;
  const search = await apiFetch(
    DRIVE_API + '?q=' + encodeURIComponent(query) + '&fields=' + encodeURIComponent('files(id,name,webViewLink)') + '&pageSize=5'
  );
  const first = Array.isArray(search?.files) ? search.files[0] : null;
  if (first?.id) {
    return {
      id: first.id,
      name: first.name || folderName,
      url: first.webViewLink || 'https://drive.google.com/drive/folders/' + first.id,
    };
  }
  const meta = { name: folderName, mimeType: 'application/vnd.google-apps.folder' };
  if (parentId) meta.parents = [parentId];
  const created = await apiFetch(
    DRIVE_API + '?fields=' + encodeURIComponent('id,name,webViewLink'),
    { method: 'POST', body: JSON.stringify(meta) }
  );
  return {
    id: created.id,
    name: created.name || folderName,
    url: created.webViewLink || 'https://drive.google.com/drive/folders/' + created.id,
  };
}

async function uploadDocToDrive(jobTitle, file, desiredFileName, rowNotes) {
  // Reuse the job's saved Drive folder; otherwise create "Organization - Post".
  let jobFolder = null;
  const savedFolder = String(rowNotes || '').match(/drive\\.google\\.com\\/drive\\/folders\\/([\\w-]+)/);
  if (savedFolder) {
    try {
      const f = await apiFetch(DRIVE_API + '/' + savedFolder[1] + '?fields=' + encodeURIComponent('id,name,webViewLink,trashed'));
      if (f?.id && !f.trashed) jobFolder = { id: f.id, name: f.name, url: f.webViewLink || 'https://drive.google.com/drive/folders/' + f.id };
    } catch (_) {}
  }
  if (!jobFolder) {
    const rootFolder = await findOrCreateDriveFolder(ROOT_DRIVE_FOLDER, '');
    jobFolder = await findOrCreateDriveFolder(sanitizeDriveFolderName(jobTitle), rootFolder.id);
  }
  const safeName = sanitizeDriveFileName(desiredFileName);

  const form = new FormData();
  form.append('metadata', new Blob([JSON.stringify({ name: safeName, parents: [jobFolder.id] })], { type: 'application/json' }));
  form.append('file', file, safeName);

  const res = await fetch(
    DRIVE_UPLOAD_API + '?uploadType=multipart&fields=' + encodeURIComponent('id,name,webViewLink,mimeType'),
    { method: 'POST', headers: { Authorization: 'Bearer ' + accessToken }, body: form }
  );
  if (res.status === 401) {
    await clearAuthToken(accessToken);
    await removeStorage(['jobvaultAuthSession']);
    accessToken = null;
    showSignedOut('Your Google session expired. Please sign in again.', true);
    throw new Error('Session expired.');
  }
  if (!res.ok) {
    let msg = 'Google Drive upload failed (' + res.status + ').';
    try {
      const body = await res.json();
      if (body?.error?.message) msg = body.error.message;
    } catch (_) {}
    throw new Error(msg);
  }
  const uploaded = await res.json();
  return {
    fileName: uploaded.name || safeName,
    fileUrl: uploaded.webViewLink || 'https://drive.google.com/file/d/' + uploaded.id + '/view',
    folderName: jobFolder.name,
    folderUrl: jobFolder.url,
  };
}

function updateDocPathPreview() {
  const idxVal = $('docJobSelect').value;
  const item = idxVal !== '' ? loadedJobs[Number(idxVal)] : null;
  const folder = item
    ? (/drive\\.google\\.com\\/drive\\/folders\\//.test(item.row[18] || '')
        ? "this job's existing Drive folder"
        : sanitizeDriveFolderName([item.row[1], item.row[2]].filter((s) => String(s || '').trim()).join(' - ') || 'Job Application'))
    : 'Select a job';
  const fileName = selectedDocFile ? buildDocFileName(selectedDocType, $('docUserId').value, selectedDocFile) : 'document.pdf';
  $('docPathPreview').textContent = 'Drive: ' + ROOT_DRIVE_FOLDER + ' / ' + folder + ' / ' + fileName;
}

function renderDocTypeBadge(docType) {
  const b = $('docTypeBadge');
  b.classList.remove('unpaid', 'paid', 'admit');
  if (docType === 'applicant_unpaid') {
    b.textContent = "Applicant's Copy [UNPAID]";
    b.classList.add('unpaid');
  } else if (docType === 'applicant_paid') {
    b.textContent = "Applicant's Copy [PAID]";
    b.classList.add('paid');
  } else if (docType === 'admit_card') {
    b.textContent = 'Admit Card';
    b.classList.add('admit');
  } else {
    b.textContent = 'Application Document';
  }
}

function resetDocUploader() {
  selectedDocFile = null;
  extractedDocInfo = null;
  selectedDocType = 'applicant_unpaid';
  lastSavedDocDriveUrl = '';
  $('docFileInput').value = '';
  $('docDropzone').classList.remove('has-file');
  $('docDropTitle').textContent = 'Choose Applicant Copy or Admit Card';
  $('docDropSub').textContent = 'Auto-reads User ID, apply time & stage · Max 14 MB';
  docDuplicateAction = 'undecided';
  docUserIdChoice = 'pdf';
  $('docPassword').value = '';
  $('docPasswordWrap').classList.add('hidden');
  $('docPasswordHint').classList.add('hidden');
  $('docReviewBox').classList.add('hidden');
  $('docStoredBox').classList.add('hidden');
  $('docValidationBox').classList.add('hidden');
  $('docOverrideWrap').classList.add('hidden');
  $('docOverrideCheck').checked = false;
  $('saveDocBtn').disabled = false;
  $('saveDocBtn').textContent = 'Save to Drive & Update Job';
  $('clearDocBtn').classList.add('hidden');
  $('openDocDriveBtn').classList.add('hidden');
  showFeedback('docFeedback', 'docMsg', '');
}

async function syncProfileSilent() {
  if (!config.spreadsheetId) return;
  try {
    const range = encodeURIComponent(escapeTab(config.profileTabName) + '!A2:B100');
    const data = await apiFetch(SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range);
    const next = {};
    for (const row of data.values || []) {
      if (row?.[0]) next[String(row[0]).trim()] = String(row[1] ?? '');
    }
    if (Object.keys(next).length) {
      cachedProfile = next;
      await setStorage({ jobvaultProfile: next });
      renderProfilePreview();
    }
  } catch (_) {}
}

async function completeLoginBootstrap() {
  showSignedIn();
  await fetchUserEmail();
  await ensureUserPersonalSheet();
  await Promise.all([loadJobs(), syncProfileSilent()]);
  chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: false });
}

function isMediaOrPdfUrl(raw) {
  try {
    const u = new URL(raw);
    return /\\.(pdf|png|jpe?g|webp)(\\?|$)/i.test(u.pathname + u.search);
  } catch (_) {
    return /\\.(pdf|png|jpe?g|webp)(\\?|$)/i.test(String(raw || ''));
  }
}

function validateCircularUrl(raw) {
  const val = String(raw || '').trim();
  if (!val) return { ok: true, level: '', message: '' };
  if (/^(chrome|chrome-extension|edge|about|view-source|devtools|brave):/i.test(val)) {
    return { ok: false, level: 'error', message: 'Browser internal pages cannot be extracted. Open a circular PDF tab or upload a file.' };
  }
  if (!/^https?:\\/\\//i.test(val)) {
    return { ok: false, level: 'error', message: 'Enter a valid http:// or https:// circular PDF link.' };
  }
  try {
    const base = String(config.apiBaseUrl || DEFAULTS.apiBaseUrl || '').trim();
    if (base) {
      const targetOrigin = new URL(val).origin;
      const appOrigin = new URL(base).origin;
      if (targetOrigin === appOrigin && !isMediaOrPdfUrl(val)) {
        return { ok: false, level: 'error', message: 'That is the JobVault web app URL, not a circular PDF. Switch to the circular PDF tab or upload the PDF file below.' };
      }
    }
  } catch (_) {}
  if (!isMediaOrPdfUrl(val)) {
    return { ok: true, level: 'warning', message: 'This link does not end in .pdf — if extraction fails, download the PDF and upload it below.' };
  }
  return { ok: true, level: '', message: '' };
}

function updateUrlHint(overrideMsg = '', overrideLevel = '') {
  const hint = $('urlHint');
  const file = $('pdfFileInput').files?.[0];
  if (overrideMsg) {
    hint.textContent = overrideMsg;
    hint.classList.remove('hidden', 'error');
    if (overrideLevel === 'error') hint.classList.add('error');
    return;
  }
  if (file) {
    hint.classList.add('hidden');
    hint.textContent = '';
    return;
  }
  const check = validateCircularUrl($('pdfUrlInput').value);
  if (check.message) {
    hint.textContent = check.message;
    hint.classList.remove('hidden', 'error');
    if (check.level === 'error') hint.classList.add('error');
  } else {
    hint.classList.add('hidden');
    hint.textContent = '';
  }
}

function updateSourcePill() {
  const pill = $('sourcePill');
  const file = $('pdfFileInput').files?.[0];
  const url = $('pdfUrlInput').value.trim();
  if (file) {
    pill.textContent = 'Source: Uploaded file (' + file.name + ')';
    pill.classList.remove('hidden');
  } else if (url) {
    pill.textContent = 'Source: PDF link';
    pill.classList.remove('hidden');
  } else {
    pill.classList.add('hidden');
    pill.textContent = '';
  }
}

function updateDropzoneLabel() {
  const file = $('pdfFileInput').files?.[0];
  const dz = $('dropzone');
  if (file) {
    if (file.size > MAX_UPLOAD_BYTES) {
      $('pdfFileInput').value = '';
      dz.classList.remove('has-file');
      $('dropTitle').textContent = 'Click to upload PDF or image';
      $('dropSub').textContent = 'English or Bangla circular · Max 14 MB';
      $('clearFileBtn').classList.add('hidden');
      showFeedback('scanFeedback', 'scanMsg', 'File is larger than 14 MB. Please compress it or paste a direct PDF link.', 'error');
      updateUrlHint();
      updateSourcePill();
      return;
    }
    dz.classList.add('has-file');
    $('dropTitle').textContent = file.name;
    $('dropSub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB · Ready to extract';
    $('clearFileBtn').classList.remove('hidden');
  } else {
    dz.classList.remove('has-file');
    $('dropTitle').textContent = 'Click to upload PDF or image';
    $('dropSub').textContent = 'English or Bangla circular · Max 14 MB';
    $('clearFileBtn').classList.add('hidden');
  }
  updateUrlHint();
  updateSourcePill();
}

function stopExtractTicker() {
  if (extractTickerId !== null) {
    clearInterval(extractTickerId);
    extractTickerId = null;
  }
}

function setExtractingUi(isExtracting, startedAtMs, sourceLabel, stage) {
  const extractBtn = $('extractBtn');
  const cancelBtn = $('cancelExtractBtn');
  if (!isExtracting) {
    stopExtractTicker();
    extractBtn.disabled = false;
    extractBtn.textContent = 'Extract Circular Details';
    cancelBtn.classList.add('hidden');
    return;
  }
  const activeStage = stage || 'reading';
  const btnPrefix = activeStage === 'downloading' ? 'Downloading PDF... ' : 'Reading circular... ';
  const updateLabel = () => {
    const elapsedMs = Math.max(0, Date.now() - startedAtMs);
    if (elapsedMs >= EXTRACT_STALE_MS) {
      stopExtractTicker();
      extractBtn.disabled = false;
      extractBtn.textContent = 'Extract Circular Details';
      cancelBtn.classList.add('hidden');
      const mins = Math.floor(elapsedMs / 60000);
      const remSecs = Math.floor((elapsedMs % 60000) / 1000);
      showFeedback(
        'scanFeedback',
        'scanMsg',
        'Stopped waiting after ' + mins + 'm ' + remSecs + 's during "' + (activeStage === 'downloading' ? 'Downloading PDF' : 'Reading circular') + '". Please retry or upload the PDF file directly.',
        'warning'
      );
      return;
    }
    const secs = Math.floor(elapsedMs / 1000);
    extractBtn.disabled = true;
    extractBtn.textContent = btnPrefix + secs + 's';
    cancelBtn.classList.remove('hidden');
  };
  stopExtractTicker();
  updateLabel();
  extractTickerId = setInterval(updateLabel, 1000);
  const statusMsg = activeStage === 'downloading'
    ? 'Step 1/2: Downloading PDF from portal (slow portals can take 30–60s) — you can switch tabs safely or click Cancel.'
    : (sourceLabel && sourceLabel !== 'circular link'
        ? 'Reading ' + sourceLabel + ' in the background — you can switch tabs safely or click Cancel anytime.'
        : 'Step 2/2: Extracting job details from PDF — you can switch tabs safely or click Cancel anytime.');
  showFeedback('scanFeedback', 'scanMsg', statusMsg, 'ok');
}

function setWebHandoffVisible(visible, needsAi = false) {
  const btn = $('openInWebExtractBtn');
  const wrap = $('scanErrorActions');
  btn.classList.toggle('hidden', !visible);
  $('openAiFromScanBtn').classList.toggle('hidden', !needsAi);
  wrap.classList.toggle('hidden', !visible && !needsAi);
}

function updateEditingBanner() {
  const banner = $('editingBanner');
  if (selectedPostIdx >= 0 && extractedPosts[selectedPostIdx]) {
    const p = extractedPosts[selectedPostIdx];
    const num = p.serialNo ? '#' + p.serialNo : '#' + (selectedPostIdx + 1);
    banner.textContent = 'Editing ' + num + ': ' + (p.postName || 'Selected post');
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
    banner.textContent = '';
  }
}

function renderPostList() {
  const section = $('postListSection');
  const listEl = $('postList');
  const summary = $('postListSummary');
  const batchBtn = $('batchSaveBtn');
  const prevScroll = listEl.scrollTop;
  listEl.textContent = '';

  if (extractedPosts.length <= 1) {
    section.classList.add('hidden');
    batchBtn.classList.add('hidden');
    updateEditingBanner();
    return;
  }

  section.classList.remove('hidden');
  const savedCount = savedPostIndices.size;
  summary.textContent = extractedPosts.length + ' positions found' + (savedCount ? ' · ' + savedCount + ' saved' : '');

  extractedPosts.forEach((p, idx) => {
    const isSaved = savedPostIndices.has(idx);
    const isEditing = selectedPostIdx === idx;
    const isChecked = checkedPostIndices.has(idx);

    const row = document.createElement('div');
    row.className = 'post-item' + (isEditing ? ' editing' : '') + (isSaved ? ' saved' : '');

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = isChecked;
    cb.setAttribute('aria-label', 'Select ' + (p.postName || 'position'));
    cb.addEventListener('change', () => {
      if (cb.checked) {
        checkedPostIndices.add(idx);
        // Load clicked post into edit form so review always matches user's pick
        selectedPostIdx = idx;
        fillExtractedForm(p, lastExtractedCircular);
        renderPostList();
      } else {
        checkedPostIndices.delete(idx);
        updateBatchButton();
      }
    });

    const bodyBtn = document.createElement('button');
    bodyBtn.type = 'button';
    bodyBtn.className = 'post-item-body';
    bodyBtn.addEventListener('click', () => {
      selectedPostIdx = idx;
      fillExtractedForm(p, lastExtractedCircular);
      renderPostList();
    });

    const top = document.createElement('div');
    top.className = 'post-item-top';

    const title = document.createElement('span');
    title.className = 'post-item-title';
    title.textContent = (p.serialNo ? p.serialNo + '. ' : '') + (p.postName || 'Untitled post');
    top.appendChild(title);

    if (isEditing) {
      const tag = document.createElement('span');
      tag.className = 'post-tag editing';
      tag.textContent = 'Editing';
      top.appendChild(tag);
    } else if (isSaved) {
      const tag = document.createElement('span');
      tag.className = 'post-tag saved';
      tag.textContent = 'Saved';
      top.appendChild(tag);
    }

    const meta = document.createElement('div');
    meta.className = 'post-item-meta';
    const metaParts = [];
    if (p.grade) metaParts.push(p.grade);
    if (p.salary) metaParts.push(p.salary);
    if (p.vacancies) metaParts.push(p.vacancies + ' posts');
    meta.textContent = metaParts.join(' · ') || 'Click to review details';

    bodyBtn.appendChild(top);
    bodyBtn.appendChild(meta);
    row.appendChild(cb);
    row.appendChild(bodyBtn);
    listEl.appendChild(row);
  });

  listEl.scrollTop = prevScroll;
  updateBatchButton();
  updateEditingBanner();
}

function updateBatchButton() {
  const batchBtn = $('batchSaveBtn');
  const count = checkedPostIndices.size;
  if (extractedPosts.length > 1 && count > 0) {
    batchBtn.textContent = 'Save ' + count + ' selected post(s) to Sheet';
    batchBtn.classList.remove('hidden');
  } else {
    batchBtn.classList.add('hidden');
  }
}

async function persistSavedIndices() {
  if (!currentExtractState) return;
  const nextState = {
    ...currentExtractState,
    savedPostIndices: Array.from(savedPostIndices),
    updatedAt: Date.now(),
  };
  currentExtractState = nextState;
  await setStorage({ jobvaultExtractState: nextState });
}

function buildSheetRow(values) {
  const nowIso = new Date().toISOString();
  const status = values.status || 'Studying';
  const id = 'JV-' + nowIso.slice(0, 10).replace(/-/g, '') + '-' + Math.random().toString(36).slice(2, 6).toUpperCase();
  return {
    id,
    row: [
      id,
      values.organization || '',
      values.postName || '',
      values.circularRef || '',
      values.grade || '',
      values.salary || '',
      values.vacancies || '',
      values.startDate || '',
      values.endDate || '',
      values.qualifications || '',
      values.ageLimit || '',
      values.applicationFee || '',
      values.applyUrl || '',
      status,
      status === 'Paid & Confirmed' ? 'Paid' : status === 'Applied - Payment Pending' ? 'Pending' : 'Unpaid',
      '',
      '',
      '',
      values.admitCardHint || '',
      nowIso,
      status === 'Paid & Confirmed' ? nowIso : '',
    ],
  };
}

function applyExtractState(state) {
  currentExtractState = state || null;
  if (!state || state.status === 'idle') {
    setExtractingUi(false);
    setWebHandoffVisible(false);
    return;
  }

  if (state.pdfUrl && !$('pdfUrlInput').value.trim()) {
    $('pdfUrlInput').value = state.pdfUrl;
    updateSourcePill();
  }
  if (state.pdfUrl) {
    pendingHandoffUrl = state.pdfUrl;
  }

  if (state.status === 'extracting') {
    const startedAt = Number(state.startedAt || state.updatedAt || Date.now());
    const sourceLabel = state.sourceType === 'file'
      ? (state.fileName || 'uploaded file')
      : 'circular link';
    setWebHandoffVisible(false);
    setExtractingUi(true, startedAt, sourceLabel, state.stage || (state.sourceType === 'url' ? 'downloading' : 'reading'));
    return;
  }

  setExtractingUi(false);

  if (state.status === 'error') {
    if (state.isHtmlError) {
      setWebHandoffVisible(true);
      showFeedback('scanFeedback', 'scanMsg', state.error || 'Server returned a webpage instead of API JSON.', 'warning');
    } else {
      setWebHandoffVisible(false, Boolean(state.needsAi));
      showFeedback('scanFeedback', 'scanMsg', state.error || 'Extraction failed.', 'error');
    }
    return;
  }

  if (state.status === 'done' && state.extracted) {
    setWebHandoffVisible(false);
    const runId = String(state.runId || '');
    const isNewRun = !runId || runId !== lastExtractRunId;

    lastExtractedCircular = state.extracted;
    extractedPosts = Array.isArray(state.extracted.additionalPosts) ? state.extracted.additionalPosts : [];
    savedPostIndices = new Set(Array.isArray(state.savedPostIndices) ? state.savedPostIndices.map(Number) : []);

    if (isNewRun) {
      lastExtractRunId = runId;
      checkedPostIndices = new Set();
      if (extractedPosts.length > 1) {
        // Default to unselected so #1 is never falsely marked Editing
        selectedPostIdx = -1;
        fillExtractedForm(
          {
            organization: state.extracted.organization || '',
            startDate: state.extracted.startDate || '',
            endDate: state.extracted.endDate || '',
            applyUrl: state.extracted.applyUrl || '',
          },
          state.extracted
        );
      } else {
        selectedPostIdx = 0;
        fillExtractedForm(state.extracted);
      }
    }

    $('extractedBoxTitle').textContent = extractedPosts.length > 1
      ? 'Extracted circular (' + extractedPosts.length + ' posts)'
      : 'Review extracted fields';
    renderPostList();
    $('extractedBox').classList.remove('hidden');

    if (isNewRun) {
      showFeedback(
        'scanFeedback',
        'scanMsg',
        extractedPosts.length > 1
          ? 'Found ' + extractedPosts.length + ' positions! Check multiple posts to save together, or click a title to review and edit.'
          : 'Details extracted! Review below and save to your Google Sheet.'
      );
    }
  }
}

// Native <select> lists open as OS windows that spill outside the popup. This draws the list
// inside the popup instead; the hidden <select> still owns .value, options and 'change' events.
function enhanceSelect(sel) {
  const wrap = document.createElement('div');
  const btn = document.createElement('button');
  const menu = document.createElement('div');
  wrap.className = 'jv-select';
  btn.type = 'button';
  btn.className = 'jv-select-btn';
  menu.className = 'jv-select-menu hidden';
  sel.parentNode.insertBefore(wrap, sel);
  wrap.append(btn, sel, menu);
  sel.classList.add('jv-native');

  const syncLabel = () => {
    const opt = sel.options[sel.selectedIndex];
    btn.textContent = opt ? opt.textContent : 'Select...';
    btn.classList.toggle('placeholder', !sel.value);
    btn.disabled = sel.disabled;
  };
  const close = () => {
    menu.classList.add('hidden');
    wrap.classList.remove('open');
  };
  const renderList = (query) => {
    const list = menu.querySelector('.jv-select-list');
    const q = String(query || '').trim().toLowerCase();
    list.textContent = '';
    Array.from(sel.options).forEach((opt) => {
      if (q && !opt.textContent.toLowerCase().includes(q)) return;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'jv-select-opt' + (opt.value === sel.value ? ' active' : '') + (opt.value ? '' : ' muted');
      item.textContent = opt.textContent;
      item.disabled = opt.disabled;
      item.addEventListener('click', () => {
        close();
        btn.focus();
        if (sel.value === opt.value) return;
        sel.value = opt.value;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      });
      list.appendChild(item);
    });
    if (!list.children.length) {
      const empty = document.createElement('div');
      empty.className = 'jv-select-empty';
      empty.textContent = 'No match';
      list.appendChild(empty);
    }
  };

  btn.addEventListener('click', () => {
    if (wrap.classList.contains('open')) {
      close();
      return;
    }
    menu.textContent = '';
    if (sel.options.length > 7) {
      const search = document.createElement('input');
      search.type = 'text';
      search.className = 'jv-select-search';
      search.placeholder = 'Search...';
      search.addEventListener('input', () => renderList(search.value));
      menu.appendChild(search);
    }
    const list = document.createElement('div');
    list.className = 'jv-select-list';
    menu.appendChild(list);
    renderList('');
    menu.classList.remove('hidden');
    wrap.classList.add('open');
    list.querySelector('.active')?.scrollIntoView({ block: 'nearest' });
    menu.scrollIntoView({ block: 'nearest' });
    menu.querySelector('.jv-select-search')?.focus();
  });
  document.addEventListener('click', (e) => {
    if (!wrap.contains(e.target)) close();
  });
  wrap.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !wrap.classList.contains('open')) return;
    e.stopPropagation();
    close();
    btn.focus();
  });

  const nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  Object.defineProperty(sel, 'value', {
    get() { return nativeValue.get.call(this); },
    set(v) { nativeValue.set.call(this, v); syncLabel(); },
  });
  sel.addEventListener('change', syncLabel);
  new MutationObserver(syncLabel).observe(sel, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
  syncLabel();
}

function renderAiForm(provider) {
  const info = AI_PROVIDERS[provider];
  const saved = aiConfig[provider] || { model: '', apiKey: '' };
  const isCustom = Boolean(saved.model) && !info.models.includes(saved.model);
  const modelSel = $('aiModel');
  modelSel.textContent = '';
  info.models.concat('__custom__').forEach((m, i) => {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m === '__custom__' ? 'Custom model ID...' : m + (i === 0 ? ' (default)' : '');
    modelSel.appendChild(opt);
  });
  $('aiProvider').value = provider;
  modelSel.value = isCustom ? '__custom__' : (saved.model || info.models[0]);
  $('aiCustomModel').value = isCustom ? saved.model : '';
  $('aiCustomModelWrap').classList.toggle('hidden', !isCustom);
  $('aiKey').value = saved.apiKey || '';
  $('aiKeyLabel').textContent = info.label + ' API key';
  $('aiNote').textContent = info.note;
  const active = aiConfig[aiConfig.provider];
  $('aiStatusTag').textContent = active?.apiKey
    ? AI_PROVIDERS[aiConfig.provider].label + ' · ' + (active.model || AI_PROVIDERS[aiConfig.provider].models[0])
    : 'Not set';
  $('aiStatusTag').classList.toggle('ready', Boolean(active?.apiKey));
}

function openAiSettings(message) {
  document.querySelector('.tab[data-tab="settings"]')?.click();
  showFeedback('aiFeedback', 'aiMsg', message, 'warning');
  $('aiCard').scrollIntoView({ block: 'start' });
  $('aiKey').focus();
}

async function init() {
  const stored = await getStorage([
    'jobvaultConfig',
    'jobvaultProfile',
    'jobvaultAlertPrefs',
    'jobvaultExtractDraftUrl',
    'jobvaultExtractState',
    'jobvaultAi',
  ]);
  if (stored.jobvaultAi) aiConfig = { ...aiConfig, ...stored.jobvaultAi };
  document.querySelectorAll('select').forEach(enhanceSelect);
  renderAiForm(aiConfig.provider === 'groq' ? 'groq' : 'gemini');
  if (stored.jobvaultConfig) {
    config = { ...DEFAULTS, ...stored.jobvaultConfig, apiBaseUrl: stored.jobvaultConfig.apiBaseUrl || DEFAULTS.apiBaseUrl };
  }
  if (stored.jobvaultProfile) cachedProfile = { ...cachedProfile, ...stored.jobvaultProfile };
  if (stored.jobvaultAlertPrefs) alertPrefs = { ...alertPrefs, ...stored.jobvaultAlertPrefs };
  if (stored.jobvaultExtractDraftUrl) {
    $('pdfUrlInput').value = String(stored.jobvaultExtractDraftUrl);
    pendingHandoffUrl = String(stored.jobvaultExtractDraftUrl);
  }
  updateUrlHint();
  updateSourcePill();
  if (stored.jobvaultExtractState) {
    applyExtractState(stored.jobvaultExtractState);
  }

  $('cfgApiUrl').value = config.apiBaseUrl || '';
  $('cfgSheetId').value = config.spreadsheetId || '';
  $('cfgAppsTab').value = config.applicationsTabName || 'Applications';
  $('cfgProfileTab').value = config.profileTabName || 'AutofillProfile';
  $('cfgAlertsEnabled').checked = alertPrefs.enabled !== false;
  $('cfgCheckInterval').value = String(alertPrefs.intervalMinutes || 30);
  $('extIdText').textContent = chrome.runtime.id;
  renderProfilePreview();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.jobvaultAuthSession?.newValue?.accessToken) {
      const nextSession = changes.jobvaultAuthSession.newValue;
      if (Number(nextSession.expiresAt || 0) > Date.now() + 30000 && !accessToken) {
        accessToken = String(nextSession.accessToken);
        getStorage(['jobvaultConfig']).then((s) => {
          if (s.jobvaultConfig) config = { ...config, ...s.jobvaultConfig };
          completeLoginBootstrap();
        });
      }
    }
    if (changes.jobvaultExtractState) {
      applyExtractState(changes.jobvaultExtractState.newValue || null);
    }
    if (changes.jobvaultAi?.newValue) {
      aiConfig = { ...aiConfig, ...changes.jobvaultAi.newValue };
      renderAiForm(aiConfig.provider === 'groq' ? 'groq' : 'gemini');
    }
  });

  document.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      $('panel-' + btn.dataset.tab).classList.add('active');
    });
  });

  $('aiProvider').addEventListener('change', () => renderAiForm($('aiProvider').value));
  $('aiModel').addEventListener('change', () => {
    const custom = $('aiModel').value === '__custom__';
    $('aiCustomModelWrap').classList.toggle('hidden', !custom);
    if (custom) $('aiCustomModel').focus();
  });
  $('aiKeyToggle').addEventListener('click', () => {
    const show = $('aiKey').type === 'password';
    $('aiKey').type = show ? 'text' : 'password';
    $('aiKeyToggle').textContent = show ? 'Hide' : 'Show';
  });
  $('aiKeyLink').addEventListener('click', () => {
    chrome.tabs.create({ url: AI_PROVIDERS[$('aiProvider').value].keyUrl });
  });
  $('openAiFromScanBtn').addEventListener('click', () => openAiSettings('Add or fix your API key, save, then go back to Scan and extract again.'));
  $('saveAiBtn').addEventListener('click', async () => {
    const provider = $('aiProvider').value;
    const info = AI_PROVIDERS[provider];
    const apiKey = $('aiKey').value.trim();
    const model = $('aiModel').value === '__custom__' ? $('aiCustomModel').value.trim() : $('aiModel').value;
    if (!apiKey) {
      showFeedback('aiFeedback', 'aiMsg', 'Paste your ' + info.label + ' API key first.', 'error');
      $('aiKey').focus();
      return;
    }
    if (!model) {
      showFeedback('aiFeedback', 'aiMsg', 'Type a custom model ID or pick one from the list.', 'error');
      return;
    }
    const prefix = info.keyPrefix.replace('...', '');
    if (prefix && !apiKey.startsWith(prefix)) {
      showFeedback('aiFeedback', 'aiMsg', 'Saved, but ' + info.label + ' keys usually start with "' + prefix + '". Double-check it if extraction fails.', 'warning');
    } else {
      showFeedback('aiFeedback', 'aiMsg', 'Saved. Extraction now uses ' + info.label + ' · ' + model + '.');
    }
    aiConfig = { ...aiConfig, provider, [provider]: { model, apiKey } };
    await setStorage({ jobvaultAi: aiConfig });
    renderAiForm(provider);
  });

  $('gateSignInBtn').addEventListener('click', async () => {
    $('gateSignInBtn').disabled = true;
    try {
      const token = await signInInteractive();
      if (token) {
        accessToken = token;
        await completeLoginBootstrap();
        setGateNote('');
      } else {
        setGateNote('Tab opened! Sign in with Google there and click Connect Extension.');
      }
    } catch (err) {
      setGateNote(err.message, true);
    } finally {
      $('gateSignInBtn').disabled = false;
    }
  });

  $('signOutBtn').addEventListener('click', async () => {
    const oldToken = accessToken;
    stopExtractTicker();
    lastExtractRunId = '';
    currentExtractState = null;
    accessToken = null;
    userEmail = '';
    loadedJobs = [];
    await clearAuthToken(oldToken);
    chrome.runtime.sendMessage({ type: 'JOBVAULT_CLEAR_EXTRACT' });
    await removeStorage(['jobvaultAuthSession', 'jobvaultExtractState', 'jobvaultExtractDraftUrl']);
    showSignedOut('Signed out. Sign in anytime to access your personal Sheet.');
  });

  $('openSheetBtn').addEventListener('click', () => {
    if (config.spreadsheetId) {
      chrome.tabs.create({ url: 'https://docs.google.com/spreadsheets/d/' + encodeURIComponent(config.spreadsheetId) + '/edit' });
    }
  });

  $('openWebBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: config.apiBaseUrl || DEFAULTS.apiBaseUrl });
  });

  $('checkAlertsTopBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: true }, (res) => {
      if (res?.error) showFeedback('scanFeedback', 'scanMsg', res.error, 'error');
      else showFeedback('scanFeedback', 'scanMsg', 'Checked alerts: ' + (res?.alertCount ?? 0) + ' urgent item(s), sent ' + (res?.notified ?? 0) + ' notification(s).');
    });
  });

  $('pdfUrlInput').addEventListener('input', (e) => {
    const val = String(e.target.value || '').trim();
    pendingHandoffUrl = val;
    updateUrlHint();
    updateSourcePill();
    setStorage({ jobvaultExtractDraftUrl: val });
  });

  $('useTabUrlBtn').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url) {
      updateUrlHint('Could not read the active tab URL.', 'error');
      return;
    }
    const check = validateCircularUrl(tab.url);
    if (!check.ok) {
      updateUrlHint(check.message, 'error');
      return;
    }
    $('pdfUrlInput').value = tab.url;
    pendingHandoffUrl = tab.url;
    updateUrlHint();
    updateSourcePill();
    setStorage({ jobvaultExtractDraftUrl: tab.url });
  });

  $('pdfFileInput').addEventListener('change', updateDropzoneLabel);
  $('clearFileBtn').addEventListener('click', () => {
    $('pdfFileInput').value = '';
    updateDropzoneLabel();
  });

  $('clearExtractBtn').addEventListener('click', () => {
    stopExtractTicker();
    lastExtractedCircular = null;
    lastExtractRunId = '';
    currentExtractState = null;
    extractedPosts = [];
    selectedPostIdx = -1;
    checkedPostIndices = new Set();
    savedPostIndices = new Set();
    $('extractedBox').classList.add('hidden');
    $('postListSection').classList.add('hidden');
    $('editingBanner').classList.add('hidden');
    $('batchSaveBtn').classList.add('hidden');
    $('extractedBoxTitle').textContent = 'Review extracted fields';
    $('pdfUrlInput').value = '';
    $('pdfFileInput').value = '';
    pendingHandoffUrl = '';
    updateDropzoneLabel();
    showFeedback('scanFeedback', 'scanMsg', '');
    setWebHandoffVisible(false);
    setExtractingUi(false);
    chrome.runtime.sendMessage({ type: 'JOBVAULT_CLEAR_EXTRACT' });
  });

  $('quickManualBtn').addEventListener('click', () => {
    $('extractedBox').classList.toggle('hidden');
    if (!$('extUrl').value && $('pdfUrlInput').value.trim()) {
      $('extUrl').value = $('pdfUrlInput').value.trim();
    }
  });

  $('openInWebExtractBtn').addEventListener('click', () => {
    const base = (config.apiBaseUrl || DEFAULTS.apiBaseUrl).replace(/\\/+$/, '');
    const target = pendingHandoffUrl
      ? base + '/?extract_url=' + encodeURIComponent(pendingHandoffUrl)
      : base;
    chrome.tabs.create({ url: target });
  });

  $('cancelExtractBtn').addEventListener('click', () => {
    stopExtractTicker();
    $('cancelExtractBtn').disabled = true;
    chrome.runtime.sendMessage({ type: 'JOBVAULT_CANCEL_EXTRACT' }, () => {
      $('cancelExtractBtn').disabled = false;
      setExtractingUi(false);
      showFeedback('scanFeedback', 'scanMsg', 'Extraction cancelled. You can edit the link or upload a PDF file to retry.', 'warning');
    });
  });

  $('extractBtn').addEventListener('click', async () => {
    setWebHandoffVisible(false);
    showFeedback('scanFeedback', 'scanMsg', '');
    if (!aiConfig[aiConfig.provider]?.apiKey) {
      openAiSettings('Set up AI first: choose a provider, paste your API key and save. Then go back to Scan and click Extract.');
      return;
    }
    const file = $('pdfFileInput').files?.[0];
    const pdfUrl = $('pdfUrlInput').value.trim();

    if (!file && !pdfUrl) {
      showFeedback('scanFeedback', 'scanMsg', 'Upload a circular PDF/image or enter a PDF link first.', 'error');
      return;
    }

    if (!file) {
      const check = validateCircularUrl(pdfUrl);
      if (!check.ok) {
        updateUrlHint(check.message, 'error');
        showFeedback('scanFeedback', 'scanMsg', check.message, 'error');
        return;
      }
      pendingHandoffUrl = pdfUrl;
    } else {
      pendingHandoffUrl = '';
    }

    const sourceType = file ? 'file' : 'url';
    const fileName = file ? file.name : '';
    const startedAt = Date.now();
    setExtractingUi(true, startedAt, file ? file.name : 'circular link', file ? 'reading' : 'downloading');

    try {
      const payload = file
        ? { pdfBase64: await fileToBase64(file), mimeType: file.type || 'application/pdf' }
        : { pdfUrl };
      if (!file && pdfUrl) {
        await setStorage({ jobvaultExtractDraftUrl: pdfUrl });
      }
      chrome.runtime.sendMessage(
        {
          type: 'JOBVAULT_START_EXTRACT',
          payload,
          pdfUrl: file ? '' : pdfUrl,
          meta: { sourceType, fileName },
        },
        (res) => {
          if (chrome.runtime.lastError && !res) {
            setExtractingUi(false);
            showFeedback('scanFeedback', 'scanMsg', 'Background worker restarted. Please try again.', 'error');
          }
        }
      );
    } catch (err) {
      setExtractingUi(false);
      showFeedback('scanFeedback', 'scanMsg', err.message, 'error');
    }
  });

  $('selectAllPostsBtn').addEventListener('click', () => {
    extractedPosts.forEach((_, idx) => checkedPostIndices.add(idx));
    renderPostList();
  });

  $('selectUnsavedPostsBtn').addEventListener('click', () => {
    checkedPostIndices = new Set();
    extractedPosts.forEach((_, idx) => {
      if (!savedPostIndices.has(idx)) checkedPostIndices.add(idx);
    });
    renderPostList();
  });

  $('clearPostSelBtn').addEventListener('click', () => {
    checkedPostIndices = new Set();
    renderPostList();
  });

  $('extEnd').addEventListener('input', () => syncExtDeadlineUi(true));
  $('extStatus').addEventListener('change', () => syncExtDeadlineUi(false));

  $('batchSaveBtn').addEventListener('click', async () => {
    const indices = Array.from(checkedPostIndices).sort((a, b) => a - b);
    if (!indices.length || !lastExtractedCircular) return;
    const status = $('extStatus').value;
    const baseEnd = lastExtractedCircular.endDate || $('extEnd').value.trim();
    const baseDl = assessCircularDeadlineBst(baseEnd, Date.now());
    if (status === 'Studying' && baseDl.expired) {
      showFeedback('scanFeedback', 'scanMsg', 'Deadline is over — cannot batch-save in Studying. Choose Past Deadline - Needs Setup or Applied - Payment Pending.', 'error');
      return;
    }
    if (status === 'Applied - Payment Pending' && baseDl.over72h) {
      showFeedback('scanFeedback', 'scanMsg', 'Deadline passed more than 72h ago — cannot save in Applied - Payment Pending. Choose Past Deadline - Needs Setup.', 'error');
      return;
    }
    $('batchSaveBtn').disabled = true;
    try {
      const rows = [];
      indices.forEach((idx) => {
        const p = extractedPosts[idx];
        if (!p || !p.postName) return;
        const postEnd = p.endDate || baseEnd;
        const postDl = assessCircularDeadlineBst(postEnd, Date.now());
        const effectiveStatus = status === 'Studying' && postDl.expired ? 'Past Deadline - Needs Setup' : status;
        const built = buildSheetRow({
          organization: lastExtractedCircular.organization || $('extOrg').value.trim(),
          postName: p.postName || '',
          circularRef: $('extRef').value.trim() || lastExtractedCircular.circularRef || '',
          grade: p.grade || '',
          salary: p.salary || '',
          vacancies: p.vacancies || '',
          startDate: lastExtractedCircular.startDate || $('extStart').value.trim(),
          endDate: postEnd,
          qualifications: p.qualifications || '',
          ageLimit: p.ageLimit || $('extAge').value.trim() || lastExtractedCircular.ageLimit || '',
          applicationFee: p.applicationFee || lastExtractedCircular.applicationFee || '',
          applyUrl: lastExtractedCircular.applyUrl || $('extUrl').value.trim(),
          admitCardHint: $('extNotes').value.trim() || lastExtractedCircular.admitCardHint || '',
          status: effectiveStatus,
        });
        rows.push(built.row);
      });
      if (!rows.length) {
        showFeedback('scanFeedback', 'scanMsg', 'No valid posts selected.', 'error');
        return;
      }
      const range = encodeURIComponent(escapeTab(config.applicationsTabName) + '!A:U');
      await apiFetch(
        SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
        { method: 'POST', body: JSON.stringify({ values: rows }) }
      );
      indices.forEach((idx) => {
        savedPostIndices.add(idx);
        checkedPostIndices.delete(idx);
      });
      await persistSavedIndices();
      await loadJobs();
      renderPostList();
      chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: false });
      showFeedback('scanFeedback', 'scanMsg', 'Saved ' + rows.length + ' post(s) to your Google Sheet! Remaining extracted posts are kept below.');
    } catch (err) {
      showFeedback('scanFeedback', 'scanMsg', err.message, 'error');
    } finally {
      $('batchSaveBtn').disabled = false;
    }
  });

  $('saveJobBtn').addEventListener('click', async () => {
    const postName = $('extPost').value.trim();
    if (!postName) {
      showFeedback('scanFeedback', 'scanMsg', 'Post Name is required.', 'error');
      return;
    }
    const status = $('extStatus').value;
    const dl = assessCircularDeadlineBst($('extEnd').value.trim(), Date.now());
    if (status === 'Studying' && dl.expired) {
      syncExtDeadlineUi(false);
      showFeedback('scanFeedback', 'scanMsg', 'Application deadline is already over — cannot save in Studying. Choose Past Deadline - Needs Setup or Applied - Payment Pending.', 'error');
      return;
    }
    if (status === 'Applied - Payment Pending' && dl.over72h) {
      syncExtDeadlineUi(false);
      showFeedback('scanFeedback', 'scanMsg', 'Deadline passed more than 72h ago — cannot save in Applied - Payment Pending. Choose Past Deadline - Needs Setup.', 'error');
      return;
    }
    $('saveJobBtn').disabled = true;
    try {
      const built = buildSheetRow({
        organization: $('extOrg').value.trim(),
        postName,
        circularRef: $('extRef').value.trim(),
        grade: $('extGrade').value.trim(),
        salary: $('extSalary').value.trim(),
        vacancies: $('extVacancies').value.trim(),
        startDate: $('extStart').value.trim(),
        endDate: $('extEnd').value.trim(),
        qualifications: $('extQual').value.trim(),
        ageLimit: $('extAge').value.trim(),
        applicationFee: $('extFee').value.trim(),
        applyUrl: $('extUrl').value.trim(),
        admitCardHint: $('extNotes').value.trim(),
        status,
      });
      const range = encodeURIComponent(escapeTab(config.applicationsTabName) + '!A:U');
      await apiFetch(
        SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range + ':append?valueInputOption=RAW&insertDataOption=INSERT_ROWS',
        { method: 'POST', body: JSON.stringify({ values: [built.row] }) }
      );
      await loadJobs();
      if (extractedPosts.length > 0 && selectedPostIdx >= 0) {
        savedPostIndices.add(selectedPostIdx);
        checkedPostIndices.delete(selectedPostIdx);
        await persistSavedIndices();
        renderPostList();
      }
      chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: false });
      showFeedback(
        'scanFeedback',
        'scanMsg',
        status === 'Applied - Payment Pending'
          ? 'Saved (' + built.id + ')! Upload your Unpaid PDF to confirm the exact 72h payment timer.'
          : 'Saved to Google Sheet as ' + built.id + '. Click "Clear extracted" when you are done with this circular.'
      );
    } catch (err) {
      showFeedback('scanFeedback', 'scanMsg', err.message, 'error');
    } finally {
      $('saveJobBtn').disabled = false;
    }
  });

  $('syncProfileBtn').addEventListener('click', async () => {
    try {
      await syncProfileSilent();
      showFeedback('fillFeedback', 'fillMsg', 'Autofill profile synced from Google Sheets.');
    } catch (err) {
      showFeedback('fillFeedback', 'fillMsg', err.message, 'error');
    }
  });

  $('fillNowBtn').addEventListener('click', async () => {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) throw new Error('No active browser tab found.');
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'JOBVAULT_AUTOFILL', profile: cachedProfile });
      const count = res?.filledCount ?? 0;
      showFeedback('fillFeedback', 'fillMsg', count > 0 ? 'Filled ' + count + ' matching field(s)!' : 'No matching fields found on this page.', count > 0 ? 'ok' : 'warning');
    } catch (_) {
      showFeedback('fillFeedback', 'fillMsg', 'Refresh the job portal tab and try again.', 'error');
    }
  });

  $('clearDocBtn').addEventListener('click', resetDocUploader);

  $('openDocDriveBtn').addEventListener('click', () => {
    if (lastSavedDocDriveUrl && /^https:\\/\\//i.test(lastSavedDocDriveUrl)) {
      chrome.tabs.create({ url: lastSavedDocDriveUrl });
    }
  });

  $('docJobSelect').addEventListener('change', () => {
    const idxVal = $('docJobSelect').value;
    const item = idxVal !== '' ? loadedJobs[Number(idxVal)] : null;
    docDuplicateAction = 'undecided';
    $('docOverrideCheck').checked = false;
    if (item) {
      const stage = suggestDocStage(selectedDocType, item.row);
      $('docNextStatus').value = stage.status;
      $('docNextPayment').value = stage.payment;
      $('docPassword').value = item.row?.[17] || '';
      if (extractedDocInfo?.userId) {
        $('docUserId').value = extractedDocInfo.userId;
        docUserIdChoice = 'pdf';
      } else if (item.row[16]) {
        $('docUserId').value = item.row[16];
        docUserIdChoice = 'ledger';
      }
    }
    updateDocPathPreview();
    renderDocValidation();
  });

  $('docNextStatus').addEventListener('change', () => {
    const s = $('docNextStatus').value;
    if (s === 'Studying' || s === 'Past Deadline - Needs Setup') $('docNextPayment').value = 'Unpaid';
    else if (s === 'Applied - Payment Pending' && $('docNextPayment').value === 'Unpaid') $('docNextPayment').value = 'Pending';
    else if (s === 'Paid & Confirmed' || s === 'Admit Card Ready') $('docNextPayment').value = 'Paid';
    renderDocValidation();
  });
  $('docNextPayment').addEventListener('change', renderDocValidation);
  $('docPassword').addEventListener('input', renderDocValidation);

  $('docUserId').addEventListener('input', () => {
    $('docOverrideCheck').checked = false;
    const u = $('docUserId').value.trim().toUpperCase();
    if (u && u === String(extractedDocInfo?.userId || '').trim().toUpperCase()) docUserIdChoice = 'pdf';
    else docUserIdChoice = 'ledger';
    updateDocPathPreview();
    renderDocValidation();
  });

  $('docAppliedAt').addEventListener('input', renderDocValidation);
  $('docOverrideCheck').addEventListener('change', renderDocValidation);

  $('docFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0] || null;
    lastSavedDocDriveUrl = '';
    $('openDocDriveBtn').classList.add('hidden');
    if (!file) {
      resetDocUploader();
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      showFeedback('docFeedback', 'docMsg', 'File is larger than 14 MB. Please upload a smaller PDF or image.', 'error');
      $('docFileInput').value = '';
      return;
    }
    selectedDocFile = file;
    extractedDocInfo = null;
    $('docDropzone').classList.add('has-file');
    $('docDropTitle').textContent = file.name;
    $('docDropSub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB · Reading document...';
    $('clearDocBtn').classList.remove('hidden');
    showFeedback('docFeedback', 'docMsg', 'Reading User ID, post name, payment status & application time...');

    try {
      const ai = aiConfig[aiConfig.provider];
      if (!ai?.apiKey) throw new Error('AI is not set up (Settings → AI for extraction), so details were not read automatically.');
      const base64 = await fileToBase64(file);
      const base = String(config.apiBaseUrl || DEFAULTS.apiBaseUrl || '').replace(/\\/+$/, '');
      const res = await fetch(base + '/api/extract-applicant-copy', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + accessToken,
        },
        body: JSON.stringify({
          pdfBase64: base64,
          mimeType: file.type || 'application/pdf',
          ai: { provider: aiConfig.provider, model: ai.model || '', apiKey: ai.apiKey },
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json?.error || 'Could not read that document automatically.');

      const ext = json.extracted || {};
      extractedDocInfo = ext;
      selectedDocType = ext.documentType || 'applicant_unpaid';
      renderDocTypeBadge(selectedDocType);

      const bestIdx = findBestJobIndexForDoc(ext);
      if (bestIdx >= 0) {
        $('docJobSelect').value = String(bestIdx);
        $('docMatchHint').textContent = 'Auto-matched';
      } else {
        $('docMatchHint').textContent = 'Pick job below';
      }
      const matchedRow = bestIdx >= 0 ? loadedJobs[bestIdx].row : null;
      $('docUserId').value = ext.userId || (matchedRow?.[16] || '');
      $('docPassword').value = matchedRow?.[17] || '';
      $('docAppliedAt').value = ext.documentType === 'applicant_unpaid'
        ? (ext.appliedAt || matchedRow?.[20] || '')
        : (matchedRow?.[20] || ext.appliedAt || '');

      const stage = suggestDocStage(selectedDocType, matchedRow);
      $('docNextStatus').value = stage.status;
      $('docNextPayment').value = stage.payment;

      $('docDropSub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB · Ready to upload to Drive';
      docDuplicateAction = 'undecided';
      docUserIdChoice = ext.userId ? 'pdf' : 'ledger';
      $('docOverrideCheck').checked = false;
      $('docReviewBox').classList.remove('hidden');
      updateDocPathPreview();
      const valRes = renderDocValidation();
      if (valRes.isPostMismatch) {
        showFeedback('docFeedback', 'docMsg', 'Wrong PDF detected for this job. Switch to the matching job or pick another PDF.', 'error');
      } else if (valRes.isDuplicateDoc) {
        showFeedback('docFeedback', 'docMsg', 'A copy of this document is already stored. Choose Keep existing or Replace.', 'warning');
      } else if (valRes.missingPaidPassword) {
        showFeedback('docFeedback', 'docMsg', 'Enter the post-payment Password / Key before saving Paid / Admit Card status.', 'warning');
      } else if (valRes.hasUidCorrection) {
        showFeedback('docFeedback', 'docMsg', 'Same job post — User ID mismatch detected. Review correction option above.');
      } else if (valRes.dupItem || valRes.rowUidConflict || valRes.stagePaymentConflict) {
        showFeedback('docFeedback', 'docMsg', 'Review the conflict in the Ledger validation box above before saving.', 'warning');
      } else {
        showFeedback('docFeedback', 'docMsg', 'Details validated! Confirm the matched job and click Save to Drive & Update Job.');
      }
    } catch (err) {
      selectedDocType = 'applicant_unpaid';
      renderDocTypeBadge(selectedDocType);
      $('docMatchHint').textContent = 'Manual pick';
      $('docAppliedAt').value = '';
      docDuplicateAction = 'undecided';
      $('docOverrideCheck').checked = false;
      $('docDropSub').textContent = (file.size / 1024 / 1024).toFixed(2) + ' MB · Ready (manual match)';
      $('docReviewBox').classList.remove('hidden');
      updateDocPathPreview();
      renderDocValidation();
      showFeedback('docFeedback', 'docMsg', (err?.message || 'Could not auto-read PDF.') + ' You can still pick the job and upload to Drive.', 'warning');
    }
  });

  $('saveDocBtn').addEventListener('click', async () => {
    if (!selectedDocFile) {
      showFeedback('docFeedback', 'docMsg', 'Choose a PDF or image file first.', 'error');
      return;
    }
    const idxVal = $('docJobSelect').value;
    if (idxVal === '' || !loadedJobs[Number(idxVal)]) {
      showFeedback('docFeedback', 'docMsg', 'Please select which job application this document belongs to.', 'error');
      return;
    }
    const valRes = renderDocValidation();
    if (valRes.isPostMismatch && (valRes.suggestedIdx >= 0 || !$('docOverrideCheck').checked)) {
      showFeedback('docFeedback', 'docMsg', 'Wrong PDF for this job post. Switch to the right job or choose another PDF.', 'error');
      return;
    }
    if (valRes.isDuplicateDoc && docDuplicateAction !== 'replace') {
      showFeedback('docFeedback', 'docMsg', 'This document type is already saved. Choose Keep existing or Replace with new PDF.', 'error');
      return;
    }
    if (valRes.dupItem) {
      showFeedback('docFeedback', 'docMsg', 'User ID ' + valRes.userId + ' is already saved on another Ledger row.', 'error');
      return;
    }
    if (valRes.isBackwardDowngrade) {
      showFeedback('docFeedback', 'docMsg', 'Cannot downgrade status here. Use Payment & admit-card keys for a protected rollback.', 'error');
      return;
    }
    if (valRes.stagePaymentConflict) {
      showFeedback('docFeedback', 'docMsg', 'Status and Payment status do not match. Fix them before saving.', 'error');
      return;
    }
    if (valRes.missingPaidPassword) {
      showFeedback('docFeedback', 'docMsg', 'Password / Key is required before moving to Paid / Admit Card status.', 'error');
      return;
    }
    if (valRes.earlyPassword) {
      showFeedback('docFeedback', 'docMsg', 'Password / Key cannot be saved before payment is completed.', 'error');
      return;
    }
    if (valRes.timestampInvalid) {
      showFeedback('docFeedback', 'docMsg', 'Invalid application timestamp format. Please fix it before saving.', 'error');
      return;
    }
    if (valRes.rowUidConflict && !$('docOverrideCheck').checked) {
      showFeedback('docFeedback', 'docMsg', 'Please confirm the User ID change before saving.', 'error');
      return;
    }
    const item = loadedJobs[Number(idxVal)];
    const userId = $('docUserId').value.trim();
    const docPassword = $('docPassword').value.trim();
    const docPwdNorm = normalizePasswordValue(docPassword);
    const appliedAt = $('docAppliedAt').value.trim() || item.row[20] || '';
    const rawNextStatus = $('docNextStatus').value;
    const rawNextPayment = $('docNextPayment').value;
    const autoPromoteDocPaid = rawNextStatus === 'Past Deadline - Needs Setup' && Boolean(docPwdNorm);
    const nextStatus = autoPromoteDocPaid ? 'Paid & Confirmed' : rawNextStatus;
    const nextPayment = autoPromoteDocPaid ? 'Paid' : rawNextPayment;
    const desiredName = buildDocFileName(selectedDocType, userId, selectedDocFile);
    const noteLabel = selectedDocType === 'admit_card'
      ? 'Admit Card'
      : selectedDocType === 'applicant_paid'
        ? 'Applicant Copy (Paid)'
        : selectedDocType === 'applicant_unpaid'
          ? 'Applicant Copy (Unpaid)'
          : 'Application Document';
    const replacingUrl = valRes.isDuplicateDoc && docDuplicateAction === 'replace' && valRes.existingSameDoc ? valRes.existingSameDoc.url : '';

    $('saveDocBtn').disabled = true;
    showFeedback('docFeedback', 'docMsg', replacingUrl ? 'Replacing PDF in Google Drive & updating Sheet...' : 'Uploading to Google Drive folder & updating your Sheet...');
    try {
      const uploaded = await uploadDocToDrive(
        [item.row[1], item.row[2]].filter((s) => String(s || '').trim()).join(' - ') || 'Job Application',
        selectedDocFile,
        desiredName,
        item.row[18]
      );
      let trashedOld = false;
      if (replacingUrl) {
        const oldId = extractDriveFileId(replacingUrl);
        if (oldId && oldId !== uploaded.fileId) {
          trashedOld = await trashDriveFile(oldId);
        }
      }
      const noteUpdates = [
        { prefix: 'Drive Folder', value: uploaded.folderUrl },
        { prefix: noteLabel, value: uploaded.fileUrl },
      ];
      if (extractedDocInfo?.feeDeadline && selectedDocType === 'applicant_unpaid') {
        noteUpdates.push({ prefix: 'Fee Deadline', value: extractedDocInfo.feeDeadline });
      }
      if (extractedDocInfo?.paymentInstruction && selectedDocType === 'applicant_unpaid') {
        noteUpdates.push({ prefix: 'Payment SMS', value: extractedDocInfo.paymentInstruction });
      }
      if (extractedDocInfo?.examDateHint && selectedDocType === 'admit_card') {
        noteUpdates.push({ prefix: 'Exam Info', value: extractedDocInfo.examDateHint });
      }
      if (valRes.isCorrectingUid && userId) {
        noteUpdates.push({ prefix: 'User ID Corrected', value: valRes.existingRowUid + ' -> ' + userId.toUpperCase() });
      }

      const nowIso = new Date().toISOString();
      const updatedRow = [...item.row];
      while (updatedRow.length < HEADERS.length) updatedRow.push('');
      updatedRow[13] = nextStatus;
      updatedRow[14] = nextPayment;
      if (userId) updatedRow[16] = userId;
      if ((valRes.isPaidStage || autoPromoteDocPaid) && docPassword) updatedRow[17] = docPassword;
      updatedRow[18] = mergeDriveNotes(updatedRow[18], noteUpdates);
      updatedRow[19] = nowIso;
      if (nextStatus === 'Applied - Payment Pending' || nextStatus === 'Paid & Confirmed' || nextStatus === 'Admit Card Ready' || !updatedRow[20]) {
        updatedRow[20] = appliedAt;
      }

      const range = encodeURIComponent(escapeTab(config.applicationsTabName) + '!A' + item.rowNumber + ':U' + item.rowNumber);
      await apiFetch(
        SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range + '?valueInputOption=RAW',
        { method: 'PUT', body: JSON.stringify({ values: [updatedRow] }) }
      );
      lastSavedDocDriveUrl = uploaded.fileUrl;
      docDuplicateAction = 'undecided';
      await loadJobs();
      chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: false });
      $('openDocDriveBtn').classList.remove('hidden');
      const okMsg = trashedOld
        ? 'Replaced old ' + noteLabel + ' (moved to Drive Trash) with "' + uploaded.fileName + '" and updated status to ' + nextStatus + '!'
        : valRes.isCorrectingUid
          ? 'Saved "' + uploaded.fileName + '" and corrected User ID (' + valRes.existingRowUid + ' → ' + userId.toUpperCase() + ')!'
          : 'Saved "' + uploaded.fileName + '" to "' + ROOT_DRIVE_FOLDER + ' / ' + uploaded.folderName + '" and upgraded stage to ' + nextStatus + '!';
      showFeedback('docFeedback', 'docMsg', okMsg);
    } catch (err) {
      showFeedback('docFeedback', 'docMsg', err?.message || 'Drive upload failed.', 'error');
    } finally {
      $('saveDocBtn').disabled = false;
    }
  });

  $('loadJobsBtn').addEventListener('click', async () => {
    try {
      await loadJobs();
      showFeedback('keysFeedback', 'keysMsg', 'Synced ' + loadedJobs.length + ' application(s).');
    } catch (err) {
      showFeedback('keysFeedback', 'keysMsg', err.message, 'error');
    }
  });

  $('jobSelect').addEventListener('change', (e) => {
    const val = e.target.value;
    if (val === '') {
      $('keyForm').classList.add('hidden');
      return;
    }
    const item = loadedJobs[Number(val)];
    if (!item) return;
    const r = item.row;
    $('keyStatus').value = r[13] || 'Studying';
    $('keyPayment').value = r[14] || 'Unpaid';
    $('keyTxId').value = r[15] || '';
    $('keyUserId').value = r[16] || '';
    $('keyPassword').value = r[17] || '';
    $('keyRollbackAck').checked = false;
    $('keyRollbackWord').value = '';
    syncKeyPasswordUi();
    syncKeyRollbackUi();
    const timer = getPaymentCountdown(r);
    const timerBox = $('keyTimerBox');
    if (timer) {
      timerBox.textContent = timer.label;
      timerBox.classList.toggle('critical', timer.critical);
      timerBox.classList.remove('hidden');
    } else {
      timerBox.classList.add('hidden');
    }
    $('keyForm').classList.remove('hidden');
  });

  $('keyStatus').addEventListener('change', () => {
    const nextStatus = $('keyStatus').value;
    if (nextStatus === 'Studying' || nextStatus === 'Past Deadline - Needs Setup' || nextStatus === 'Expired') {
      $('keyPayment').value = 'Unpaid';
    } else if (nextStatus === 'Applied - Payment Pending' && $('keyPayment').value === 'Unpaid') {
      $('keyPayment').value = 'Pending';
    } else if (nextStatus === 'Paid & Confirmed' || nextStatus === 'Admit Card Ready') {
      $('keyPayment').value = 'Paid';
    }
    syncKeyPasswordUi();
    syncKeyRollbackUi();
  });
  $('keyPayment').addEventListener('change', () => {
    syncKeyPasswordUi();
    syncKeyRollbackUi();
  });
  $('keyPassword').addEventListener('input', syncKeyPasswordUi);
  $('keyRollbackAck').addEventListener('change', syncKeyRollbackUi);
  $('keyRollbackWord').addEventListener('input', syncKeyRollbackUi);
  $('keyRollbackCancelBtn').addEventListener('click', () => {
    const idx = $('jobSelect').value;
    const item = idx !== '' ? loadedJobs[Number(idx)] : null;
    if (!item) return;
    $('keyStatus').value = item.row[13] || 'Studying';
    $('keyPayment').value = item.row[14] || 'Unpaid';
    $('keyRollbackAck').checked = false;
    $('keyRollbackWord').value = '';
    syncKeyPasswordUi();
    syncKeyRollbackUi();
  });

  $('updateKeyBtn').addEventListener('click', async () => {
    const idx = $('jobSelect').value;
    if (idx === '') return;
    const item = loadedJobs[Number(idx)];
    if (!item) return;
    const rawNextStatus = $('keyStatus').value;
    const rawNextPayment = $('keyPayment').value;
    const rawUid = $('keyUserId').value.trim();
    const uidNorm = /^(n\\/?a|none|-+)$/i.test(rawUid) ? '' : rawUid.toUpperCase();
    const rawPwd = $('keyPassword').value.trim();
    const pwdNorm = normalizePasswordValue(rawPwd);
    const autoPromoteKeyPaid = rawNextStatus === 'Past Deadline - Needs Setup' && Boolean(pwdNorm);
    const nextStatus = autoPromoteKeyPaid ? 'Paid & Confirmed' : rawNextStatus;
    const nextPayment = autoPromoteKeyPaid ? 'Paid' : rawNextPayment;

    if (rawUid && /\\s/.test(rawUid)) {
      showFeedback('keysFeedback', 'keysMsg', 'User ID cannot contain spaces — enter only the ID code.', 'error');
      return;
    }
    if (uidNorm.length >= 3) {
      const dup = loadedJobs.find((j, jIdx) => jIdx !== Number(idx) && String(j.row?.[16] || '').trim().toUpperCase() === uidNorm);
      if (dup) {
        showFeedback('keysFeedback', 'keysMsg', 'User ID "' + uidNorm + '" already belongs to "' + (dup.row?.[2] || 'another job') + '".', 'error');
        return;
      }
    }
    if ((nextStatus === 'Paid & Confirmed' || nextStatus === 'Admit Card Ready') && nextPayment !== 'Paid') {
      showFeedback('keysFeedback', 'keysMsg', 'Status is "' + nextStatus + '", so Payment must be "Paid".', 'error');
      return;
    }
    if (nextStatus === 'Applied - Payment Pending' && nextPayment === 'Paid') {
      showFeedback('keysFeedback', 'keysMsg', 'Payment is "Paid" while Status is still "Applied - Payment Pending". Change status to "Paid & Confirmed" or Payment to "Pending".', 'error');
      return;
    }

    const paidStage = isPaidOrBeyondStage(nextStatus, nextPayment);
    const prevPaidStage = isPaidOrBeyondStage(item.row[13] || 'Studying', item.row[14] || 'Unpaid');
    const statusOrPaymentChanged = (item.row[13] || 'Studying') !== nextStatus || (item.row[14] || 'Unpaid') !== nextPayment;
    const rollback = analyzeKeyRollback(item.row, nextStatus);

    if (rollback) {
      if (!$('keyRollbackAck').checked || $('keyRollbackWord').value.trim().toUpperCase() !== 'ROLLBACK') {
        syncKeyRollbackUi();
        showFeedback('keysFeedback', 'keysMsg', 'Check the rollback acknowledgement and type ROLLBACK to confirm.', 'error');
        return;
      }
    }

    if (paidStage && !pwdNorm && (!prevPaidStage || statusOrPaymentChanged)) {
      syncKeyPasswordUi();
      showFeedback('keysFeedback', 'keysMsg', 'Password / Key is required before moving to "' + nextStatus + '" (Paid). You only receive the password after payment.', 'error');
      $('keyPassword').focus();
      return;
    }
    if (!paidStage && pwdNorm && !(rollback && rollback.clearsPassword)) {
      syncKeyPasswordUi();
      showFeedback('keysFeedback', 'keysMsg', 'Password / Key cannot be saved before payment is completed. Mark status as Paid first or clear the password.', 'error');
      return;
    }

    const nowIso = new Date().toISOString();
    const updatedRow = [...item.row];
    while (updatedRow.length < HEADERS.length) updatedRow.push('');
    let trashedLabels = [];
    let failedLabels = [];
    if (rollback) {
      $('updateKeyBtn').disabled = true;
      for (const doc of rollback.docsToTrash) {
        const fid = extractDriveFileId(doc.url);
        if (!fid) { trashedLabels.push(doc.label); continue; }
        const ok = await trashDriveFile(fid);
        if (ok) trashedLabels.push(doc.label);
        else failedLabels.push(doc.label);
      }
      const nextPayRollback = (nextStatus === 'Studying' || nextStatus === 'Past Deadline - Needs Setup' || nextStatus === 'Expired')
        ? 'Unpaid'
        : nextStatus === 'Applied - Payment Pending'
          ? 'Pending'
          : nextStatus === 'Paid & Confirmed'
            ? 'Paid'
            : nextPayment;
      updatedRow[13] = nextStatus;
      updatedRow[14] = nextPayRollback;
      updatedRow[15] = rollback.clearsTxId ? '' : $('keyTxId').value.trim();
      updatedRow[16] = rollback.clearsUserId ? '' : rawUid;
      updatedRow[17] = rollback.clearsPassword ? '' : rawPwd;
      updatedRow[20] = rollback.clearsAppliedAt ? '' : updatedRow[20];
      const cleanedNotes = stripDocNotes(updatedRow[18], rollback.prefixes);
      const auditParts = [];
      if (trashedLabels.length) auditParts.push('trashed ' + trashedLabels.join(', '));
      if (rollback.clearsUserId) auditParts.push('cleared User ID');
      if (rollback.clearsPassword) auditParts.push('cleared Password');
      if (rollback.clearsTxId) auditParts.push('cleared TxID');
      if (rollback.clearsAppliedAt) auditParts.push('cleared Applied At');
      const auditLine = 'Rollback (' + nowIso.slice(0, 10) + '): ' + rollback.fromStatus + ' -> ' + rollback.toStatus + (auditParts.length ? ' (' + auditParts.join(', ') + ')' : '');
      updatedRow[18] = cleanedNotes ? cleanedNotes + '\\n' + auditLine : auditLine;
      updatedRow[19] = nowIso;
    } else {
      updatedRow[13] = nextStatus;
      updatedRow[14] = nextPayment;
      updatedRow[15] = $('keyTxId').value.trim();
      updatedRow[16] = rawUid;
      updatedRow[17] = rawPwd;
      updatedRow[19] = nowIso;
    }

    try {
      const range = encodeURIComponent(escapeTab(config.applicationsTabName) + '!A' + item.rowNumber + ':U' + item.rowNumber);
      await apiFetch(
        SHEETS_API + '/' + encodeURIComponent(config.spreadsheetId) + '/values/' + range + '?valueInputOption=RAW',
        { method: 'PUT', body: JSON.stringify({ values: [updatedRow] }) }
      );
      item.row = updatedRow;
      await setStorage({ jobvaultCachedJobs: loadedJobs.map((x) => x.row), jobvaultCachedJobsAt: Date.now() });
      updateStatsAndAlerts();
      if (autoPromoteKeyPaid) {
        $('keyStatus').value = updatedRow[13];
        $('keyPayment').value = updatedRow[14];
      }
      if (rollback) {
        $('keyPayment').value = updatedRow[14];
        $('keyTxId').value = updatedRow[15];
        $('keyUserId').value = updatedRow[16];
        $('keyPassword').value = updatedRow[17];
        $('keyRollbackAck').checked = false;
        $('keyRollbackWord').value = '';
      }
      syncKeyPasswordUi();
      syncKeyRollbackUi();
      chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: false });
      if (rollback && failedLabels.length) {
        showFeedback('keysFeedback', 'keysMsg', 'Rolled back to ' + nextStatus + ', but could not trash ' + failedLabels.join(', ') + ' in Drive. Remove it manually.', 'warning');
      } else if (rollback) {
        showFeedback('keysFeedback', 'keysMsg', trashedLabels.length ? 'Rolled back to ' + nextStatus + ' and moved ' + trashedLabels.join(', ') + ' to Drive Trash.' : 'Rolled back to ' + nextStatus + '.');
      } else if (autoPromoteKeyPaid) {
        showFeedback('keysFeedback', 'keysMsg', 'Password saved — promoted to Paid & Confirmed (Paid)!');
      } else {
        showFeedback('keysFeedback', 'keysMsg', nextPayment === 'Paid' ? 'Paid & keys saved! Payment alerts stopped.' : 'Saved changes for "' + (item.row[2] || 'this application') + '" in Google Sheets.');
      }
    } catch (err) {
      $('updateKeyBtn').disabled = false;
      showFeedback('keysFeedback', 'keysMsg', err.message, 'error');
    }
  });

  $('testNotifyBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'JOBVAULT_TEST_NOTIFICATION' }, () => {
      showFeedback('cfgFeedback', 'cfgMsg', 'Test notification sent.');
    });
  });

  $('runAlertScanBtn').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'JOBVAULT_CHECK_ALERTS', force: true }, (res) => {
      showFeedback('cfgFeedback', 'cfgMsg', 'Checked alerts: ' + (res?.alertCount ?? 0) + ' urgent, ' + (res?.notified ?? 0) + ' sent.');
    });
  });

  $('createFreshSheetBtn').addEventListener('click', async () => {
    try {
      showFeedback('cfgFeedback', 'cfgMsg', 'Creating new Google Sheet...');
      const created = await createPersonalVaultSheet('Personal Job Vault');
      config.spreadsheetId = created.spreadsheetId;
      config.applicationsTabName = created.applicationsTabName;
      config.profileTabName = created.profileTabName;
      await persistAccountSheet(config.spreadsheetId, 'Personal Job Vault');
      await loadJobs();
      showFeedback('cfgFeedback', 'cfgMsg', 'Switched to a fresh Personal Job Vault sheet.');
    } catch (err) {
      showFeedback('cfgFeedback', 'cfgMsg', err.message, 'error');
    }
  });

  $('saveCfgBtn').addEventListener('click', async () => {
    config = {
      apiBaseUrl: $('cfgApiUrl').value.trim(),
      spreadsheetId: $('cfgSheetId').value.trim(),
      applicationsTabName: $('cfgAppsTab').value.trim() || 'Applications',
      profileTabName: $('cfgProfileTab').value.trim() || 'AutofillProfile',
    };
    alertPrefs = {
      enabled: $('cfgAlertsEnabled').checked,
      intervalMinutes: Number($('cfgCheckInterval').value) || 30,
    };
    await setStorage({ jobvaultConfig: config, jobvaultAlertPrefs: alertPrefs });
    chrome.runtime.sendMessage({ type: 'JOBVAULT_RESCHEDULE_ALARM' });
    showFeedback('cfgFeedback', 'cfgMsg', 'Settings and reminder schedule saved.');
  });

  try {
    accessToken = await restoreStoredToken();
    await completeLoginBootstrap();
  } catch (_) {
    showSignedOut('');
  }
}

document.addEventListener('DOMContentLoaded', init);
`;
}

function buildReadme(options: ExtensionBuildOptions): string {
  const dedicated = (options.chromeExtensionClientId || '').trim();
  return `# JobVault Chrome Extension (v1.9.2)

Manifest V3 Chrome extension with built-in Google Sign-In, automatic personal Google Sheet creation, 2-stage background circular PDF extraction matching the web app, quick Applicant Copy / Admit Card upload into Google Drive (\`JobVault Documents/{Job Title}/\`) with automatic stage upgrade & 72h timer start/stop, multi-select batch save with persistent Saved badges, portal autofill, admit-card key storage, and recurring 72-hour unpaid payment notifications.

## Pre-configured details
- Server URL: ${options.apiBaseUrl}
- Spreadsheet Mode: ${options.lockToMySheet && options.sheetMeta ? `Pre-linked to ${options.sheetMeta.spreadsheetId}` : 'Universal (auto-creates a personal "Personal Job Vault" Google Sheet inside each user\'s own Google Drive)'}
- Sign-in Mode: ${dedicated ? 'Native Chrome Extension Client ID' : 'JobVault Web Connect Bridge'}

## Install & Sign In
1. Unzip this folder and open \`chrome://extensions\`.
2. Enable **Developer mode** and click **Load unpacked**.
3. Open **JobVault** and click **Sign in with Google** -> click **Connect Extension** in the opened tab.
`;
}

export async function downloadChromeExtensionZip(options: ExtensionBuildOptions): Promise<void> {
  const zip = new JSZip();
  const [icon16, icon48, icon128] = await Promise.all([
    generatePngIcon(16),
    generatePngIcon(48),
    generatePngIcon(128),
  ]);

  const useLockedSheet = Boolean(options.lockToMySheet && options.sheetMeta?.spreadsheetId);
  const dedicatedExtClientId = (options.chromeExtensionClientId || '').trim();

  zip.file('manifest.json', JSON.stringify(buildManifest(options), null, 2));
  zip.file('popup.html', buildPopupHtml());
  zip.file('popup.css', buildPopupCss());
  zip.file('background.js', buildBackgroundJs(options.apiBaseUrl));
  zip.file('content.js', buildContentJs());
  zip.file(
    'popup.js',
    buildPopupJs({
      apiBaseUrl: options.apiBaseUrl,
      spreadsheetId: useLockedSheet ? options.sheetMeta!.spreadsheetId : '',
      applicationsTabName: useLockedSheet ? options.sheetMeta!.applicationsTabName : 'Applications',
      profileTabName: useLockedSheet ? options.sheetMeta!.profileTabName || 'AutofillProfile' : 'AutofillProfile',
      profile: useLockedSheet ? options.profile : ({} as AutofillProfile),
      useNativeChromeOAuth: Boolean(dedicatedExtClientId),
    })
  );
  zip.file('README.md', buildReadme(options));
  zip.file('icons/icon16.png', icon16);
  zip.file('icons/icon48.png', icon48);
  zip.file('icons/icon128.png', icon128);

  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'jobvault-chrome-extension.zip';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
