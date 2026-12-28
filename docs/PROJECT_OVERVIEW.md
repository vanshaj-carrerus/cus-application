# CUS Application (RecruitAI) — Project Overview

> Written for analysis alongside another project. Snapshot of branch `vanshaj` (some work is uncommitted/in progress; see §10).
> Generated from reading the code, not from a spec — verify details against the source paths cited.

## 1. What it is

A recruiting-operations platform with two halves:

1. **Web app (Next.js 16 / React 19 / MongoDB)** — recruiters manage jobs, candidates, resumes and applications; AI scores matches, tailors resumes, writes cover letters, and runs analytics. Candidates get their own restricted portal.
2. **"CUS Assist" Chrome extension (MV3)** — runs in the *candidate's/marketer's own browser*, searches job portals (LinkedIn, Indeed, Glassdoor, ZipRecruiter, Naukri) and company career sites, and **auto-fills and submits applications** using the candidate's recorded profile. The server plans runs, answers form questions, and records results.

Core design principle: **an application is a statement made on the candidate's behalf**, so answers only come from the recorded profile (never guessed); unknown required questions are saved as `NEEDED` for a human to answer once, then reused forever.

## 2. Tech stack

| Area | Choice |
|---|---|
| Framework | Next.js `16.3.4` App Router, React `19.2.8`, TypeScript 5 (**non-standard Next — read `node_modules/next/dist/docs/` before changing conventions; `AGENTS.md`**) |
| UI | Tailwind 4, Radix UI primitives, lucide-react, recharts, shadcn-style `components/ui` |
| DB | MongoDB via Mongoose 9 (`lib/db/mongodb.ts`) |
| Auth | Cookie session JWT (`jose`), bcryptjs; middleware in `proxy.ts` (Next 16 replacement for middleware) |
| AI | Gemini SDK (`@google/generative-ai`) + OpenAI-compatible fallbacks (Mistral → Groq → OpenRouter) in `lib/adapters/multiProviderAdapter.ts`; a separate single-provider adapter `aiApiAdapter.ts` |
| Files | Cloudflare R2 (S3 client) for generated resumes; local disk (`storage/generated`) for proof screenshots, served via authenticated `/api/files/[...path]` |
| Docs | `pdf-parse`, `mammoth` (resume parsing), `pdfGenerator.ts` (resume PDFs) |
| Extension | Plain TS bundled by esbuild (`scripts/build-extension.mjs`) → `extension/dist` + zip served for download |
| Other deps | Playwright (present, but the extension deliberately does *not* use it), `@ngrok/ngrok` (dev tunneling), zod |

Scripts: `npm run dev | build | start | lint | seed | build:extension`.

## 3. Repository layout

```
app/
  (app)/            Staff UI: dashboard, jobs, candidates, applications, resumes, analytics,
                    apply-queue, portals, recruiters, admin, settings
  (portal)/portal/  Candidate-facing UI: applications, apply-queue, portals, profile
  api/              Route handlers (see §6)
  login/
components/         layout/ (sidebar, topbar, nav-items), shared/ (apply panels, portals panel,
                    saved-answers, site-accounts, helper-setup), ui/
lib/
  models/           Mongoose models + enums.ts (roles, statuses, PERMISSIONS)
  auth/             session, rbac (what a role can do), scope (whose records), current-user
  api/              handler.ts (withAuth), helperAuth.ts (Bearer-token auth for extension)
  services/         Business logic (matching, tailoring, analytics, portal apply/sync, …)
  automation/       Form-filling + AI decision logic (shared with the extension)
  adapters/         AI + job-API clients
  portals/          catalog.ts (portal definitions), linkedin.ts, helperCandidate.ts
  storage/          fileStorage.ts (R2 or local), r2.ts
  security/crypto.ts  AES-256-GCM for stored passwords
extension/
  manifest.json     "CUS Assist" v1.18.2, MV3, <all_urls>
  src/              background.ts, content.ts, external-apply.ts, linkedin-*.ts, ai-agent.ts,
                    auto-login.ts, gmail-reader.ts, google-chooser.ts, main-world.ts, popup.ts
  src/portals/      per-portal adapters + registry + urls + PLAYBOOKS.md
proxy.ts            Auth gate for pages + API
scripts/            seed.ts, build-extension.mjs
```

## 4. Roles & permissions

Roles (`lib/models/enums.ts`): `SUPER_ADMIN, ADMIN, RECRUITER, HIRING_MANAGER, CANDIDATE`.
A `PERMISSIONS` map (`jobs:read|write|sync`, `candidates:*`, `matching:*`, `applications:read|write|approve`, `resumes:*`, `analytics:read`, `ai:copilot`, `admin:manage`, `autoapply:manage`, `assist:use`) is checked by `hasPermission`/`assertPermission` (`lib/auth/rbac.ts`). `CANDIDATE` users link to a `Candidate` via `User.candidateId` and may only act on themselves (`assist:use`, `applications:read`).

Permissions say *what* a role can do; `lib/auth/scope.ts` says *to whom*. `SUPER_ADMIN`: everyone. `ADMIN`: candidates assigned to them or to a recruiter/hiring manager in the departments and teams they handle, and those people's accounts. `RECRUITER`/`HIRING_MANAGER`: candidates assigned to them. **Every route that touches a candidate or anything carrying a `candidateId` must call `assertCandidateAccess`/`canAccessCandidate` (async: await it) or filter with `candidateFilter`/`byCandidateFilter`.** Jobs are shared by all staff.

Departments and teams (`Department`, `Team`, managed by super admins in Users & roles) are referenced from `User.departmentIds`/`teamIds`: membership for employees, responsibility for admins. A team belongs to one department; handling a department covers its teams. `Candidate.assigneeIds` holds everyone assigned, `assignedRecruiterId` the main one; only `assignmentService.ts` changes them.

Auth paths: `proxy.ts` verifies the session cookie and injects `x-user-id/role/email` headers; `/login` and `/api/auth/login` are public; `/api/helper/applications/*` bypasses the cookie and uses its own Bearer token (`withHelperAuth`, SHA-256-hashed `HelperToken`, one per paired browser).

## 5. Data model (Mongoose, `lib/models/`)

- **Users/orgs:** `User`, `Department`, `Team`, `Company`, `AuditLog`, `Notification`, `Task`
- **Jobs:** `Job` (externalJobId+source, AI analysis, quality score, difficulty), `SyncLog`, `JobMatch` (scored candidate↔job fit)
- **Candidates:** `Candidate` (profile, experience/education, skills, work-authorization, address, preferred roles/locations, AI profile, cached `applicationDossier`), `Resume` (versions, tailored), `AutoApplyProfile` (keywords, locations, daily limit, must-have flags)
- **Applications:** `Application` (status pipeline `PENDING_MATCHING → … → APPLIED → SCREENING → INTERVIEW → OFFER → HIRED/REJECTED/WITHDRAWN`, plus separate `automationStatus`: `NOT_QUEUED … READY_TO_APPLY, APPLY_REQUESTED, SUBMITTED, FAILED`), `ApplicationAttempt` (step log, screenshots, per-board), `Interview`, `Email`
- **AI bookkeeping:** `AiAction`, `AiAnalysis`, `AiConversation`
- **Portal automation:** `PortalConnection` (candidate's account on a portal; password AES-GCM encrypted, never returned by APIs), `PortalSnapshot` (synced profile data + apply-run records), `PortalJobClaim` (prevents double-applying across parallel sessions), `SavedAnswer` (per-candidate question→answer memory; `ANSWERED`/`NEEDED`, source `STAFF|CANDIDATE|BOT`), `SiteAccount` (accounts the automation created on employer career sites, encrypted), `HelperToken`

## 6. API surface (`app/api/`)

- **Core CRUD:** `jobs`, `candidates`, `applications`, `resumes`, `users`, `invites`, `org/{departments,teams}`, `candidates/[id]/assignees`, `dashboard`, `analytics` (+ `ai-insights`, `marketing`), `system/health`, `files/[...path]`, `auth/{login,logout,me}`
- **AI:** `ai/{candidate-analysis, job-analysis, resume-analysis, resume-tailor, cover-letter, interview, search}` (natural-language search)
- **Candidate-scoped:** `candidates/[id]/{analyze, answers, auto-apply-profile, find-jobs, portal-access}`, `candidates/upload-resume`
- **Application workflow:** `applications/[id]/{prepare, assist, attempts, outcome}`, `applications/counts`
- **Portals (staff):** `portals/{connections, snapshots, apply, site-accounts}`
- **Candidate portal:** `portal/{me, applications, answers}`
- **Extension ("helper") — Bearer-token auth:** `helper/pair`, `helper/download`, `helper/applications/[id]/{claim, answers, events, resume}`, `helper/portals/{apply, sync}`. `helper/portals/apply` is a single action-multiplexed endpoint: `plan | resume | claim | progress | answers | result | finish` plus AI "rescue" calls.
- **Ingest:** `auto-apply/ingest`, `jobs/sync`

## 7. Key flows

### 7.1 Recruiting pipeline
Job ingestion (`jobApiAdapter`, `jobSyncService`, `jobIngestionService`) → AI job analysis → `matchingService` scores candidate↔job (`JobMatch`) → `resumeTailorService`/`aiTailor` rewrite the resume, `coverLetterService` writes a cover letter, PDF via `pdfGenerator` → application moves to `READY_TO_APPLY` → a human clicks **Apply** (`APPLY_REQUESTED`) → the extension claims it (`helper/applications/[id]/claim`), fills the employer form, a person verifies/submits → outcome recorded.

### 7.2 Portal auto-apply "Start run" (`lib/services/portalApplyService.ts`)
1. `planApply`: requires a portal with `autoApply: true` + a `PortalConnection`; builds search specs from the candidate's preferred roles/locations (falls back to `AutoApplyProfile`), enforces a daily cap, excludes already-applied job IDs, and queues retryable failed jobs first. `fallbackSearches` progressively loosens a search (older dates → drop city → alternate titles) unless profile marks a part as required.
2. Extension (`background.ts`) opens ordinary tabs per search, reads results via a portal adapter (`extension/src/portals/registry.ts` routes by hostname), and per job calls `claim` (so parallel sessions never double-apply).
3. Apply step: LinkedIn Easy Apply modal (`linkedin-apply.ts`), Indeed/Glassdoor/ZipRecruiter/Naukri adapters, or the shared **company-site driver** (`external-apply.ts`) for employer/ATS forms (Workday "Autofill with Resume", etc.).
4. Form answering (`lib/automation/formEngine.ts`, ~840 lines, shared between server and extension): detect fields → look up `SavedAnswer` → ask the model (`answerModel.ts`, using candidate facts + a cached **dossier** from `dossier.ts`) → validate (choices must match the form's own options) → fill. Unknown required questions are recorded `NEEDED`; `questionTriage.ts` classifies them as `ignore` (page machinery: OTP, CAPTCHA, search boxes), `answer` (profile already answers it), or `ask` (real question for the candidate).
5. Results recorded (`APPLIED | SKIPPED | FAILED | NEEDS_HUMAN`) with optional screenshot; run state `RUNNING/PAUSED/DONE/STOPPED/FAILED`. `RUN_TARGET = 10` per run; `MAX_ATTEMPTS = 4` per job.

### 7.3 AI "rescue" (newest, uncommitted)
When the automation is stuck (no Apply button, login rejected, step not accepted), `extension/src/ai-agent.ts` sends a compact snapshot to the server; `stepDecider.ts` / `pageAnalysis.ts` return actions referencing **only element indexes the extension sent** and **value tokens from a fixed list** (`EMAIL, PASSWORD, EMAIL_CODE, FULL_NAME, …`). A `NEVER` regex blocks destructive/payment actions. Budget: 15 min, ≤10 rescues. Related: `auto-login.ts` (sign-in / account creation, OTP via `gmail-reader.ts`, `google-chooser.ts`), `siteAccounts.ts` + `SiteAccount` (generated per-site passwords, encrypted).

### 7.4 Portal sync
Extension reads a candidate's LinkedIn profile/messages/saved/applied jobs from their own signed-in browser (`helper/portals/sync` → `PortalSnapshot`); no password stored (`extensionSync`, `loginInBrowser`).

## 8. Safety / policy rules baked into the code

(from `formEngine.ts`, `PLAYBOOKS.md`, models) — useful to compare against another project:
- Answers only from recorded profile; never invent; blank = absent. Answer `null` when unknown.
- Voluntary self-ID (gender, race, disability, veteran) → pick "decline to self-identify"; government/financial IDs never filled; legal attestations never auto-ticked.
- Candidate signs in themselves; CAPTCHAs/verification are completed by a person (the run waits).
- Never overrides a human-written `SavedAnswer` with a model answer.
- Stored credentials encrypted AES-256-GCM (`ENCRYPTION_KEY`), `select: false`, never returned; helper tokens stored as SHA-256 hashes only.
- `hostPolicy.ts` classifies apply URLs: `ATS | EMPLOYER | AGGREGATOR | BOARD | SESSION` and detects ~14 ATS vendors.
- Daily application cap per candidate; `PortalJobClaim` prevents duplicate applications.
- Historical note: comments say "nothing here ever clicks Next or Submit: the person does" (assist mode); the newer run-based flow auto-submits. These two modes coexist — worth checking when auditing.

## 9. Configuration

Env vars (read in `lib/env.ts`; values are in a local `.env`, not committed — do not share it):
`MONGODB_URI`, `JOB_API_URL/HOST/KEY`, `AI_API_URL/KEY`, `AI_MODEL` (default `gemini-flash-lite-latest`), `AUTH_SECRET`, `AUTH_COOKIE_NAME` (default `recruitai_session`), `ENCRYPTION_KEY`; optional `GEMINI_API_KEY`, `GROQ_API_KEY`, `MISTRAL_API_KEY`, `OPENROUTER_API_KEY`; Cloudflare R2 settings in `lib/storage/r2.ts`.

Portal catalog (`lib/portals/catalog.ts`): 16 portals defined; `autoApply: true` for LinkedIn, Indeed, Naukri, Glassdoor, ZipRecruiter. Others (SimplyHired, Jooble, Monster, Dice, CareerBuilder, Wellfound, foundit, Shine, Instahyre, Hirist, TimesJobs) are connection-only.

Adding a portal — documented in `extension/src/portals/PLAYBOOKS.md` (playbook → ids/URLs → adapter + registry → catalog flag → optional manifest page-world script).

## 10. Status, caveats, things worth scrutiny

- **In progress / uncommitted:** AI rescue agent, auto-login, Gmail OTP reader, Google account chooser, LinkedIn search split, dossier/triage/pageAnalysis/stepDecider, SiteAccount model + panel + API, Glassdoor/Indeed adapters. Recent commits: "linkedin, indeed, and glassdoor auto applications are in work".
- **Tests:** `npm test` runs the unit tests and the auto-apply tests (`extension-agent/tests`, `lib/automation/formEngine.test.ts`), which need Playwright's Chromium (`npx playwright install chromium`). They use model pages, so a portal is only trusted after supervised runs (Auto-apply agent page).
- `README.md` is the default create-next-app text — no project docs existed before this file.
- Extension requests `<all_urls>` host permission and injects a content script in all frames; a MAIN-world script on job boards. Security review territory.
- Gmail reading (`gmail-reader.ts`) for verification codes and per-site generated passwords are the most sensitive features; check consent/scope handling.
- Automating applications and account creation may violate portal ToS (LinkedIn/Indeed etc.) and risks account restrictions — the code comments acknowledge verification-check risk with parallel sessions.
- Dev-leftover: `dailyCap` comment notes a low test limit is overridden by `RUN_TARGET`.
- Non-standard Next.js 16: `proxy.ts` instead of `middleware.ts`; consult bundled docs before editing framework-level code.

## 11. Suggested questions for the cross-project analysis

- Do both projects share auth/RBAC, AI-provider fallback chain, or encrypted-credential patterns that could be extracted?
- How does each handle "never guess" answer validation vs. LLM freedom?
- Compare job-ingestion and matching pipelines, and the extension ↔ server protocol (single multiplexed `action` endpoint here).
