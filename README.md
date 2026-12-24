# JobVault — Personal Job Tracker & Chrome Extension

JobVault is a personal job-application tracker built mainly for Bangladesh government and private recruitment circulars (Bangla & English).

## Features

- **Google sign-in** (Firebase Auth) with Google Sheets and Drive access.
- **Extract Circular** — upload a PDF/image, paste a PDF URL, or paste text; Gemini AI extracts the organization, posts, grade, salary, vacancies, dates, qualifications, fees, and more.
- **Applications Ledger** — track applications, payment status, deadlines, and admit cards. Data is stored in your own Google Sheet.
- **Applicant Copy / Admit Card upload** — AI reads User ID, payment status, fee deadline, and SMS payment instructions.
- **Autofill Profile & Extension Studio** — build and download a personal Chrome extension that autofills application forms.
- **Deadlines dashboard** — summary of upcoming and closing circulars.

## Tech Stack

- React 19, TypeScript, Vite, Tailwind CSS 4
- Express server (`server.ts`) serving the API and the Vite app
- Google Gemini (`@google/genai`), Firebase Auth, Google Sheets / Drive APIs
- `pdfjs-dist` for PDF preview, `jszip` for building the extension

## Prerequisites

- [Node.js](https://nodejs.org/) 20 or newer (npm included)
- A [Gemini API key](https://aistudio.google.com/apikey)
- A Firebase project with **Google** sign-in enabled (config is in `firebase-applet-config.json`)

## Running Locally

1. Open a terminal in the project folder:

   ```powershell
   cd "C:\Rasel-P\Personal Job Volt\personal-job-vault"
   ```

2. Install dependencies:

   ```powershell
   npm install --legacy-peer-deps
   ```

3. Create your environment file from the example:

   ```powershell
   copy .env.example .env
   ```

   Then edit `.env`:

   ```env
   GEMINI_API_KEY="your_real_gemini_api_key"
   APP_URL="http://localhost:3000"
   # Optional: override the Gemini model (default: gemini-helium, with fallbacks)
   # GEMINI_MODEL="gemini-3.5-flash-lite"
   # Optional: change the port (default: 3000)
   # PORT=3000
   ```

4. Start the dev server:

   ```powershell
   npm run dev
   ```

5. Open <http://localhost:3000> in your browser and sign in with Google.

> If Google sign-in fails on localhost, add `localhost` to **Firebase Console → Authentication → Settings → Authorized domains**.

## Scripts

| Command           | Description                                        |
| ----------------- | -------------------------------------------------- |
| `npm run dev`     | Start Express + Vite dev server (hot reload)       |
| `npm run build`   | Build the frontend into `dist/`                    |
| `npm run start`   | Run the server (set `NODE_ENV=production`)         |
| `npm run preview` | Preview the Vite build only (no API)               |
| `npm run lint`    | Type-check with TypeScript                         |
| `npm run clean`   | Remove `dist` and `server.js` (needs a bash shell) |

## Production Build & Run

```powershell
npm run build
$env:NODE_ENV="production"
npx tsx server.ts
```

The server then serves `dist/` and the API on `http://localhost:3000`.

## Deploying to Render

`render.yaml` is included:

1. Push the project to GitHub.
2. In Render, create a **Blueprint** (or Web Service) from the repository.
3. Set the `GEMINI_API_KEY` environment variable in the dashboard.
4. Add your Render domain to Firebase **Authorized domains**.

Health check endpoint: `GET /api/health`.

## API Endpoints

All endpoints except `/api/health` require `Authorization: Bearer <Google access token>`.

| Method | Path                           | Purpose                                         |
| ------ | ------------------------------ | ----------------------------------------------- |
| GET    | `/api/health`                  | Health check                                    |
| POST   | `/api/preview-circular`        | Safe server-side proxy to preview a PDF URL     |
| POST   | `/api/extract-circular`        | Extract circular data with Gemini               |
| POST   | `/api/extract-applicant-copy`  | Read an Applicant Copy or Admit Card            |

Limits: uploaded/linked files up to 14 MB (PDF, PNG, JPG, WEBP).

## Project Structure

```
personal-job-vault/
├── server.ts            # Express API + Vite/static hosting
├── src/
│   ├── App.tsx          # Main app
│   ├── components/      # UI views (ledger, extract, autofill, extension studio…)
│   └── lib/             # Firebase auth, Google Sheets/Drive, deadlines, extension builder
├── public/              # Static assets
├── render.yaml          # Render deployment config
└── .env.example         # Environment variable template
```

## Troubleshooting

- **"Gemini API key is not configured"** — set `GEMINI_API_KEY` in `.env` and restart.
- **Quota / 429 errors** — free Gemini limits were hit; wait a minute or set a different `GEMINI_MODEL`.
- **Google sign-in popup blocked or unauthorized domain** — allow popups and add your domain in Firebase Authorized domains.
- **PDF URL can't be fetched** — the portal may block servers or need login; download the PDF and use **Upload PDF** instead.
- **Install peer-dependency errors** — use `npm install --legacy-peer-deps`.
