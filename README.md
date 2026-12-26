# JobVault — Personal Job Tracker & Chrome Extension

JobVault is a personal job-application tracker built mainly for Bangladesh government and private recruitment circulars (Bangla & English).

## Features

- **Google sign-in** (Firebase Auth) with Google Sheets and Drive access.
- **Gov Jobs** — live running government circulars from [Alljobs by Teletalk](https://alljobs.teletalk.com.bd/jobs/government). Open a post, read the circular PDF in JobVault, extract it into the ledger, then continue to apply.
- **Extract Circular** — upload a PDF/image, paste a PDF URL, or paste text; AI (Gemini or Groq) extracts the organization, posts, grade, salary, vacancies, dates, qualifications, fees, and more.
- **AI settings** (account menu, top right) — choose Gemini or Groq, pick a model, and add your own API key. Saved in the browser. Extraction only works after this is set up; clicking Extract without it opens AI settings.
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
- Each user needs their own [Gemini](https://aistudio.google.com/apikey) or [Groq](https://console.groq.com/keys) API key, added in the app under **AI settings**
- A Firebase project with **Google** sign-in enabled (config is in `firebase-applet-config.json`)

## Running Locally

1. Open a terminal in the project folder:

   ```powershell
   cd "C:\Rasel-P\Personal Job Volt\personal-job-vault"
   ```

2. Install dependencies:

   ```powershell
   npm install
   ```

3. Create your environment file from the example:

   ```powershell
   copy .env.example .env
   ```

   Then edit `.env`:

   ```env
   APP_URL="http://localhost:3000"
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

## Deploying to Vercel

This app is a Vite frontend plus an Express API. `vercel.json` keeps the Vite build and sends `/api/*` to the Express server.

1. Push the project to the GitHub repo connected to Vercel (`job-vault` if that is the linked repo).
2. Import or redeploy the project on Vercel. Framework should be Vite.
3. Add the Vercel domain to Firebase **Authorized domains**.

Vercel Hobby accepts request bodies up to **4.5 MB**. Circular PDFs larger than that should be extracted from a URL, or the app should be hosted on Render (below), which already runs `server.ts` as a long-lived Node process.

## Deploying to Render

`render.yaml` is included:

1. Push the project to GitHub.
2. In Render, create a **Blueprint** (or Web Service) from the repository.
3. No AI key is needed on the server; users add their own in **AI settings**.
4. Add your Render domain to Firebase **Authorized domains**.

Health check endpoint: `GET /api/health`.

## API Endpoints

All endpoints except `/api/health` require `Authorization: Bearer <Google access token>`.

| Method | Path                           | Purpose                                         |
| ------ | ------------------------------ | ----------------------------------------------- |
| GET    | `/api/health`                  | Health check                                    |
| GET    | `/api/gov-circulars`           | Live Teletalk government organizations / posts  |
| GET    | `/api/gov-circulars/:jobId`    | One government post plus circular PDF URL       |
| POST   | `/api/preview-circular`        | Safe server-side proxy to preview a PDF URL     |
| POST   | `/api/extract-circular`        | Extract circular data with Gemini or Groq       |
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

- **"Set up AI first"** — open **AI settings** from the account menu (top right) and add your Gemini or Groq API key.
- **Quota / 429 errors** — free AI limits were hit; wait a minute or pick another model / provider in **AI settings**.
- **Groq can't read a PDF** — Groq gets the first 3 PDF pages as images, so use the vision model `qwen/qwen3.8-27b`. For long or dense scanned circulars, Gemini is more reliable.
- **Google sign-in popup blocked or unauthorized domain** — allow popups and add your domain in Firebase Authorized domains.
- **PDF URL can't be fetched** — the portal may block servers or need login; download the PDF and use **Upload PDF** instead.
- **Vercel `ERESOLVE` / esbuild** — Vite 8 needs `esbuild` 0.27 or 0.28. This repo pins `esbuild@^0.28.0`; run a fresh `npm install` and push `package-lock.json`.
