# Backend contract — LMS Box on Firebase

Binding for every module in this repo. Plan and rationale: `../docs/FIREBASE_MIGRATION_PLAN.md`.
If the code needs something this file does not allow, change this file first, not the code alone.

## Project

| | |
|---|---|
| Firebase project | `interactive-media-2a1fc` (shared with the Lernportal `allgemeinbildung.web.app`; that app lives in another repo and is **not** changed from here — one exception: the bridge page `/lmsbox-sso` for «Single sign-on» below) |
| Auth | Firebase Auth, email/password. Username `vorname.nachname` → `{username}@lernende.bbw.ch`; input containing `@` is used as is. «Passwort vergessen?» only explains the way: the teacher sends a reset link (Lernportal, «Reset-Link», `generatePasswordResetLink`, no mail) or a start password. Firebase's own reset mails do not reach @lernende.bbw.ch (tested 15.10.2026). The first login (start password → own password) stays in the Lernportal |
| Database for this app | named Firestore database **`lmsbox`**, location `europe-west6` (Zurich) |
| Roster (read only) | `(default)` database, `students/{uid}`: `name, username, bbwEmail, classId, classIds[], mustSetPassword, active` — a student may read their own doc, a teacher all |
| Teacher | custom claim `role == "teacher"` on the ID token |
| Functions | codebase `lmsbox`, region `europe-west6` |

Never deploy without a target: `--only firestore:lmsbox` and `--only functions:lmsbox`. An untargeted deploy from this folder must not be able to touch the Lernportal's rules or functions.

## Ids

```
enc(x)        = encodeURIComponent(x)            // assignmentId and subId contain spaces, dots, umlauts
assignmentDoc = enc(assignmentId)
draftDoc      = `${uid}__${enc(assignmentId)}__${enc(subId)}`
pairDoc       = `${uid}__${enc(assignmentId)}`
pasteDoc      = `${uid}__${enc(assignmentId)}__${enc(subId)}__${eventId}`   // eventId: [A-Za-z0-9]{8,40}, made by the page
quizDoc       = `${uid}__${enc(unit)}`
analyseDoc    = `${enc(classId)}__${enc(assignmentId)}__${enc(subId)}`        // class ids are [A-Za-z0-9-], enc() leaves them as they are
mapDoc        = `${uid}__${enc(mapId)}`
```

`assignmentId` is the file name in `content/` without `.json`. `subId` is the key in `subAssignments`, typos included — the vault iframes refer to both verbatim.

`unit` is the Publish page of a unit on lehrmittel.aburossi.ch: `decodeURIComponent(location.pathname.replace(/\+/g, " "))` without the leading `/`, 1–300 characters. publish.js computes it; it is the same page that keys `st-quiz:<pathname>` in localStorage. Renaming a note on Publish starts a new `unit`; the old document stays and is no longer read.

Sub-assignment keys contain dots (`"A. Grundsätze …"`). Documents holding them are written as whole maps with `set()`. No `update()` with string field paths on such keys.

## Collections in `lmsbox`

| Path | Fields | Student | Teacher |
|---|---|---|---|
| `assignments/{assignmentDoc}` | the content JSON unchanged, plus `assignmentId` — with solutions and rubrics | none | read, write |
| `publicAssignments/{assignmentDoc}` | the public copy of the same assignment (see «Public copy») | get, also without sign-in | read |
| `drafts/{draftDoc}` | `uid, classId, assignmentId, subId, title, type, questions[], answers[{questionId, answer}], updatedAt` | read/create/update own only | read all |
| `feedback/{pairDoc}` | `uid, assignmentId`, the evaluator result (`results[]`, `date_str`, …), `released`, `releaseSettings{kurzbericht, ausfuehrlich, punkte, loesung}`, `publishedAt` | none | read, write |
| `feedbackReleased/{pairDoc}` | `uid, assignmentId, results[], date_str, releaseSettings, publishedAt`, for a 0–5 entry also `skala`, `gesamt` (see «Liveview assessment») — already filtered | read own | read, write, delete |
| `formativUsage/{pairDoc}` | `uid, assignmentId, slots` — `slots` is a map keyed `"<subId>::<questionId>"` (`formativ.slotKey`); an entry is `{state, at}` while the first request runs, and when done also `textHash, rubrik_version, request_id, prompt_version, duration_ms, pseudonym, names_masked, gesendet, result{zustand, kriterien[]}` — the **latest** attempt — plus `frueher[]` (earlier attempts, oldest first, same fields without `state`) and `pendingAt` while a further request runs (see «Formative feedback: attempts, trail, overview»). `ausfaelle[]` (`{at, request_id}`, at most 20) lists technically failed tries that reached the model, for the cost report; an entry with only those has `state: 'frei'`. Written by the function with a precondition `update()` that replaces `slots` whole | none | read |
| `quizProgress/{quizDoc}` | `uid, unit, last{known, total, date}, hard[], updatedAt` — the self-test («Kurztest») at the end of a unit on lehrmittel.aburossi.ch: result of the last complete run (`date` an ISO string from the device clock) and the terms marked «Nochmals» in that run | get/create/update/delete own only | none |
| `mindmapDrafts/{mapDoc}` | `uid, mapId, nodes, updatedAt` — the student's own branches on a mindmap of `allgemeinbildung.github.io/mindmap` (see «Mindmap editor») | get/create/update own only | get (by id, since 30.10.2026, see «Mindmap print view») |
| `teacherMaterials/{enc(einheitId)}` | the teacher material of one E-B unit for the preparation page (see «Teacher materials»): `einheitId, assignmentId, generiertAm, lehrpersonKarten, hpTeacher, vollfassung, uploadedAt` — with model answers, rubrics and teacher notes | none | read |
| `klassenanalysen/{analyseDoc}` | the KI-Klassenanalyse of one card for one class (see «Class analysis»): `classId, assignmentId, subId, state, analyse{…}, basis{klassengroesse, begonnen, abgeschlossen}, modell, model_version, tokens{eingabe, ausgabe, denken, gesamt}, response_id, erstellt, dauer_ms, verworfen{…}, gestartet, laeuft_seit, ausloeser, ausgeloest_von, fehler` — students only as uids | none | read |
| `pasteEvents/{pasteDoc}` | `uid, assignmentId, subId, questionId, kind, chars, excerpt, at` — `kind` one of `paste` (a paste got past the block), `drop` (text dragged in), `bulk` (one change inserted ≥ 40 characters), `fast` (≥ 60 characters in under 3 s, faster than typing); `chars` the number of characters inserted; `excerpt` the first 300 of them | create own only | read |

Rules that must hold:

- A student can never read or write another student's `drafts`, and never reads `feedback` or `formativUsage` directly.
- `drafts`: the document id must start with `request.auth.uid + "__"` **and** `uid` in the data must equal `request.auth.uid`. No delete for students.
- `drafts` documents carry no name. Name and class for the dashboard come from the roster join on `uid`.
- `formativUsage` is written only by the function (Admin SDK).
- `pasteEvents`: students create, never read, update or delete — not even their own, so a student cannot erase an entry. Same id and `uid` checks and the same school-account and server-time (`at`) conditions as `drafts`. An entry is a hint for the teacher, not proof: the page decides what it reports, and a student who blocks the request reports nothing.
- `drafts` can be written only by a password sign-in with an address ending in `@lernende.bbw.ch` (or a single-sign-on session made by `boxSsoToken`, see «Single sign-on»), and `updatedAt` must be the server time. Anonymous sessions read nothing. This raises the bar; it does not prove roster membership (rules cannot read the roster in `(default)`). That is why the dashboard looks drafts up by the uids on the class roster and never by the `classId` a draft carries, and why it renders every draft field as text or through `dashboard/modules/sanitize.js`.
- `quizProgress`: the document id must start with `request.auth.uid + "__"` **and** `uid` must equal `request.auth.uid`; written only by a password sign-in with `@lernende.bbw.ch`, `updatedAt` is the server time, `unit` cannot change on update. A student may delete their own document. No `list`: the page reads exactly one document by id. No teacher access — the self-test serves the learner only; a teacher view would be another purpose and needs its own consent (`../docs/KURZTEST_FIREBASE_PLAN.md`).
- `quizProgress` carries no name and no class, and the direction of the test (`mode`) is not stored: it stays in the browser.
- `mindmapDrafts`: the document id must start with `request.auth.uid + "__"` **and** `uid` must equal `request.auth.uid`; written only by a password sign-in with `@lernende.bbw.ch`, `updatedAt` is the server time, `mapId` cannot change on update. No `list`, no delete (an empty map is saved as an empty `add` list). The teacher may `get` a document by id, nothing else: no `list`, no write (decision Pietro, 30.10.2026 — see «Mindmap print view» for the purpose; any other teacher use is a decision of its own, like `quizProgress`).
- `publicAssignments` is written only by `scripts/upload-assignments.mjs` (Admin SDK), in the same batch as `assignments`. Anyone may `get` a document; nobody may `list` the collection or write to it.
- `klassenanalysen`: `get` and `list` only with `role == "teacher"`. Nobody writes through the rules; only the functions `boxKlassenanalyse` and `boxKlassenanalyseAuto` write (Admin SDK).
- `teacherMaterials`: `get` and `list` only with `role == "teacher"`. Students (also via single sign-on), guests and anonymous sessions read nothing. Nobody writes through the rules; only `scripts/upload-teacher-materials.mjs` (Admin SDK) writes.
- Everything not listed is denied.

## Public copy and guest mode

The student page reads the assignment from `publicAssignments`, signed in or not. The copy is a **whitelist** of the content JSON, made by `scripts/public-assignment.mjs` and nothing else:

```
{ assignmentId, assignmentTitle, formativ?: boolean,
  subAssignments: { [subId]: { type, titel?, formativ?: boolean, questions: [{ id, text, formativ?: boolean }] } } }
```

No `solution`, no `solution_keys`, no rubric, nothing that is not listed. A `formativ` that is an object in the content becomes `true` (the page only needs to know whether to show the button; the rubric stays in `assignments` for the function). A field added to the content later stays private until it is added here.

Without sign-in the page runs as a **guest**:

- The assignment is shown at once; the login dialog opens only when the visitor asks for it, and can be closed again.
- Answers are kept in this browser only, in a separate IndexedDB database `LMS_GuestDB` (never in `LMS_AssignmentsDB`, which belongs to the signed-in account and is emptied on logout or account change). A login neither reads nor clears it. Guest answers are never written to Firestore and never sent anywhere.
- No formativ, no released feedback, no paste hints — guests make no request but the assignment `get`.
- After a sign-in the page reloads and shows that account's drafts; guest text is not taken over into the account.
- `?hinweis=kurz` (since 25.10.2026, for host pages that explain guest mode once per page): the guest banner is one link «Mit Schulkonto anmelden» that opens the login dialog (Lernportal and password). Without it, or with another value, the full banner as before; signed-in pages are not affected.

Limits the rules enforce on `drafts` (security rules have no loops and a 1000-expression budget, so these are fixed small numbers):

- required: `uid, classId, assignmentId, subId, answers, updatedAt`; optional: `title, type, questions`. `assignmentId` and `subId` cannot change on update.
- at most 6 `answers` and 6 `questions` (content has at most 2 per sub-assignment); a question is `{id, text}` only.
- all `answer` strings together at most 200 000 characters. The page must show the student an error when a save is refused, not fail silently.

Limits the rules enforce on `quizProgress`:

- required and only: `uid, unit, last, hard, updatedAt`; `last` is exactly `{known, total, date}`.
- `total` int 1…50, `known` int 0…`total`, `date` an ISO time string (`YYYY-MM-DDT…Z`), at most 40 characters.
- `hard` a list of at most 20 strings of at most 120 characters each, and not longer than `total` (real units have at most 14 terms).

Limits the rules enforce on `mindmapDrafts`:

- required and only: `uid, mapId, nodes, updatedAt`; `mapId` 1–300 characters, `nodes` a string of at most 20 000 characters.
- The rules cannot parse `nodes`; the page treats what it reads as untrusted (see «Mindmap editor»).

`assignments` carries the solutions and rubrics: only a teacher reads it (until 16.10.2026 every non-anonymous sign-in could, self-registered accounts included). Students and guests read `publicAssignments`; the formativ function reads `assignments` with the Admin SDK.

Rolled out 16.10.2026 (live upload → page → rules); the temporary fallback to `assignments` in `js/api.js` is removed.

Student queries on `drafts` and `feedbackReleased` must carry `where('uid', '==', uid)`.

Emulator-only exception: the Firestore emulator applies one ruleset to every database. So that the roster read works locally, the `lmsbox` rules contain a read-only `students/{uid}` match (own doc or teacher, no writes). In production that collection does not exist in `lmsbox`; the real roster is protected by the Lernportal's rules on `(default)`.

Release filter (moved from the old Cloud Function into the dashboard, which writes `feedbackReleased`): per result keep `question_id, question_text`; `score` unless `punkte === false`; `concise_feedback` unless `kurzbericht === false`; `detailed_feedback` unless `ausfuehrlich === false`, and with the trailing `(Lösung: …)` removed unless `loesung` is true. Un-releasing deletes the `feedbackReleased` doc.

## Teacher materials (`teacherMaterials`, preparation page)

Origin: review 25.10.2026, Wow 3 («Vorbereitungsmodus»), decision b in
`weiterentwicklung-paket/review-ux/ENTSCHEIDE_2026-10-25.md`. Until then this material lay nowhere behind a login (D8).

```
teacherMaterials/{enc(einheitId)}       // einheitId e.g. "EB-5.1.1"
{ einheitId,                             // = lehrperson-karten.json "einheit" = hpTeacher.json "einheit"
  assignmentId,                          // = hpTeacher.json "assignmentId", the Publish page of the unit
  generiertAm,                           // = hpTeacher.json "generiert_am" (YYYY-MM-DD)
  lehrpersonKarten,                      // varianten/E-B/obsidian/<k>/lehrperson-karten.json, unchanged
  hpTeacher,                             // varianten/E-B/obsidian/<k>/hpTeacher.json, unchanged
  vollfassung,                           // [{id, webcode, titel, text}] — the building blocks this unit uses that are
                                         // not in the core booklet (tools/eb_daten.py heft_ort: «Vollfassung für Lehrpersonen»),
                                         // text = register field `text` unchanged; [] if none
  uploadedAt }                           // server time of the upload
```

- Read only by a teacher (custom claim `role == "teacher"`), `get` and `list`. Everyone else is denied, including a student signed in by password or by `boxSsoToken`, an anonymous session and a visitor without sign-in.
- Written only by `scripts/upload-teacher-materials.mjs` with the Admin SDK: dry run by default, `--live --key <path> --yes` writes, a key path inside the repo is refused (as `upload-assignments.mjs`). One document per unit, replaced whole with `set()`. The script refuses a document over 900 000 bytes.
- The preparation page saves nothing. It computes the plan in the browser; the teacher prints it or copies the link.
- Nothing from this collection goes to a page a student can open, and nothing from it goes to a language model.
- The time ranges shown to teachers come from `hpTeacher.wege` (computed by the renderer, decision c); the page does not invent its own.
- `vollfassung` holds publisher text (the full booklet version for teachers, decision 25.10.2026). Like the rest of this document it is never shown to students or guests.
- Preparation page `vorbereitung.html`: a teacher picks unit, class (3J/4J), date and number of lessons; the page shows a plan, the class links (`#hp=S|M|L` preselection and the short link `abu-hko.ch/<code>` from `weiterentwicklung-paket/kurzlinks/SCHEMA.md`), a printable handout and the `vollfassung`. A non-teacher sees only a sign-in hint and makes no read on `teacherMaterials`.
## Liveview assessment: summative, scale 0–5 (since 06.11.2026, not deployed)

The local evaluator (`evaluator/`, not Firestore) rates the **final text**, mildly, with no hints (hints are formativ's job; formativ data — `formativUsage`, trail — is not read and has no effect on these numbers). The prompt carries question, answer text and model solution, never a name.

- Per result, in addition to `question_id, question_text, score, concise_feedback, detailed_feedback`: `skala: 5`, `completeness_score` (0–5, elements of the model solution addressed), `correctness_score` (0–5, only factual errors lower it; `completeness_score == 0` ⇒ `0`), `elements_total`, `elements_found` (integers or `null`), optional `unsicher: true` (the model's number was missing or invalid and was replaced), optional `uebernommen: true` (answer not sent in a «changed only» run: the last 0–5 result is carried over).
- `score` stays for compatibility and is derived: `round((2·completeness + correctness) / 3)`, half up. It is what «Punkte» releases to students.
- `concise_feedback` (0–5): the status plus, briefly, **what** is missing, incomplete or wrong, stated as a fact, about 15 words at most — «✔️ vollständig», «◐ teilweise – es fehlen Verjährung und Kompensation durch Freizeit», «❌ Sachfehler: …», «⭕ fehlt». No advice, no instructions («ergänze …», «überlege …»), never the model solution verbatim.
- Per history entry: `skala: 5` and `gesamt: { wert, prozent, fragen, skala }` = `(2·Σcompleteness + Σcorrectness) / (3·n)` over **all** results of the entry (an empty answer counts as 0), `wert` with one decimal, `prozent = wert/5·100`, both half up. `/update_feedback` takes `completeness_score` / `correctness_score` and recomputes `score` and `gesamt`; `/get_feedback` recomputes `gesamt` of 0–5 entries.
- **Old format:** a result or entry without `skala` is 0–3 (`score` = correctness). It is never migrated or converted and has no `gesamt`; the dashboard labels it «Altformat 0–3».
- The dashboard may copy these fields into `feedback/{pairDoc}` (teacher only).
- The overall value includes questions the dashboard leaves out of a release (empty answers, `getFilteredFeedbackData`): the release hides a «no answer» feedback from the student, the summative value still counts it as 0. `getFilteredFeedbackData` therefore computes `gesamt` from the **unfiltered** results before it drops any, and the release carries that value.

**Release of a 0–5 entry (`feedbackReleased`, since 06.11.2026, not deployed).** In addition to the release filter above:

- Per result: `skala: 5` always (a format mark, no number about the work); `completeness_score`, `correctness_score` only with `punkte` (they are the parts of `score`; releasing one without the other would give the other away). `elements_total`, `elements_found`, `unsicher`, `uebernommen` are **not** released: the element count is the model's own breakdown and is not corrected when the teacher edits the numbers by hand.
- Per document: `skala: 5` always; `gesamt: { wert, prozent, fragen, skala }` only with `punkte` (same reason; the whole assignment, unanswered questions as 0); `publishedAt` (server time of the release, every release — also a released old-format entry).
- A document or result without `skala` is old format (0–3) and is shown as before.
- Rules: `feedbackReleased` has no field list (teacher writes, student reads own), so nothing changes in `firestore.lmsbox.rules`.

**Switched off for students (06.11.2026, decision Pietro): `SUMMATIV_FUER_LERNENDE = false` in `js/summativ-flag.js`.** One constant, read by the student page and the Liveview; nothing else switches it. While it is `false`:

- Student page: a 0–5 document or result is not shown at all — no badge, no «Vollständigkeit»/«Korrektheit», no «Gesamt Aufgabe», no «Bewertet am», **no lock** (editors stay editable, the formativ bar stays visible and works). The page behaves as if those results were not there. Old-format results (no `skala`) are shown exactly as before. The code below stays and applies again as soon as the constant is `true`.
- Liveview: a 0–5 entry cannot be released. The card's release panel shows a note instead of the release controls (only «Zurückziehen» if a release from earlier still exists); the class release («Klasse freigeben») skips 0–5 entries and says how many, «Alle zurückziehen» still works for every card; the lock hints («🔒 Die Freigabe sperrt …») are not shown. Old-format releases work as before.
- Tests set the constant to `true` by serving a changed copy of the file (`test/e2e-bewertung.mjs`, `test/e2e-dashboard.mjs`); the file in the repo stays `false`.

The rest of this section describes the behaviour with the constant `true`.

**Student page (`js/studentFeedback.js`), read once when the page loads:**

- Badge per question: 0–5 shows `x/5`, red below 3, yellow at 3, green at 4 and 5; old format shows `x Punkte`, 2 orange, 3 green, else red. With `punkte` and 0–5 also «Vollständigkeit x/5» and «Korrektheit x/5», same colours.
- Overall value: with `punkte` and a valid `gesamt` of a 0–5 document, every frame of the assignment shows «Gesamt Aufgabe: x.x/5 · y %» under its questions. Every frame reads the same document (`pairDoc` = uid + assignmentId), which holds the whole assignment: no merging across frames. Not for old format. There is no per-sub-assignment value: the release leaves out unanswered questions, so a value made from the released results would be too high.
- **Lock:** when the document is 0–5 and holds at least one 0–5 result of this frame's sub-assignment, the frame shows «Bewertet am dd.mm.yyyy» above the questions (date from `date_str` of the entry, the assessment; if that has no date, `publishedAt`) and makes its editors read-only (`quill.enable(false)`); the formativ button is hidden and refuses to run. The lock never writes: no text is changed, no save is started, a save already waiting (debounce, unsynced marker) still runs. Un-releasing deletes the document; on the next load the sub-assignment is editable again. Old-format releases do not lock.
- **The lock is client side only.** The rules still let the student write the draft (another browser, an old tab, a direct write). The teacher's numbers do not change by that — they belong to the assessed text in the evaluator — but the draft may differ from the assessed text afterwards.

## Summative assessment: Liveview area «Summative Bewertung» (since 06.11.2026, not deployed)

A teacher-only area of `dashboard/liveview.html` (button «📝 Summative Bewertung», module `dashboard/modules/summativ.js`, CSS `dashboard/summativ.css`). It is separate from the ⚡ quick assessment on the student cards (0–5, above), which stays as the teacher's quick estimate. **Nothing of this area is written to Firestore and nothing is released to students**: the records live in the local evaluator only. No rule changes.

**Scope.** One class (roster class id) and one page = one `assignmentId` (every iframe of a vault page carries the same `assignmentId`). The list shows every roster member of the class with a status: «nicht bewertet» (no record), «bewertet», «geändert» (a draft of the page is newer than the one the record was made from: `entwurf_stand`), plus «✎» when the teacher edited deductions by hand. Drafts are read once per opening/refresh with `where('uid', 'in', ≤30 roster uids)` and `where('assignmentId', '==', …)` (`api.js` `fetchClassPageDrafts`), the same «by uid of the roster» rule as the live listeners; the class id a draft carries is not looked at.

**Making records.** «Bewertung erstellen» for one person, for the ticked persons or for the whole class: one request after the other, with progress, «Abbrechen» stops before the next person, an error is shown in that person's row and the run goes on. Existing records are overwritten only after one confirmation (the previous record is kept in `frueher[]`, at most 5).

**Evaluator routes** (`evaluator/live_server.py`, `localhost:5000`, all `POST`, JSON):

| Route | Input | Output |
|---|---|---|
| `/summativ_assess` | `{ className, assignmentId, studentName, studentData, entwurfStand? }` — `studentData` as for `/assess` (`fetchDraftContent` shape) | `{ status: 'success', data: record, kategorien }`, errors `{ error }` with 400/404/500 |
| `/summativ_get` | `{ className, assignmentId, studentNames: [..] }` (at most 200) | `{ data: { [studentName]: record }, kategorien }` — only names with a readable record |
| `/summativ_update` | `{ className, assignmentId, studentName, questionId, abzuege: [{ art, betrag, begruendung }] }` (replaces the deductions of that question) | `{ status: 'success', data: record, kategorien }`; `400 { error }` when an invariant is broken (nothing is saved) |

`studentName` and `className` are used for the local file only; the prompt carries neither (Router §4). Only answered questions go to the model; questions without an answer are scored in code.

**Storage.** `.secrets/liveview/<class>/<assignment>/_summativ/<student>.json` (same sanitised folder names as the ⚡ files, its own subfolder, its own format; the ⚡ files are not touched):

```
{ format: 'summativ-v1', student_name, class_name, assignment_id, titel,
  erstellt, geaendert|null, entwurf_stand|null, manuell: bool,
  fragen: [ { question_id, nr, question_text, antwort, musterloesung, beantwortet,
              werte: { completeness, correctness, elements_total, elements_found, unsicher? } | null,
              abzuege: [ { art: 'vollstaendigkeit'|'korrektheit', betrag, begruendung, quelle: 'ki'|'lehrperson' } ],
              hinweise: [ text ], punkte } ],
  gesamt: { punkte, max, prozent, kategorie, kategorie_text },
  frueher: [ older records without frueher ] }
```

`antwort` is the plain text the model got (`utils.clean_html`), `musterloesung` the solution text; both are shown to the teacher as text only.

**Points.** Every question is worth **1 point**, in steps of **0.2** (0, 0.2, 0.4, 0.6, 0.8, 1). Internally everything is counted in whole fifths, so no rounding error can enter. Page maximum = number of questions of the page (all sub-assignments of the content file); page points = sum of the question points. Invariants, checked by the server on every write (and `/summativ_update` refuses to save otherwise):

- every `betrag` is a positive multiple of 0.2 (0.2 … 1.0); `art` is one of the two kinds; `begruendung` is text, at most 500 characters; at most 10 deductions per question;
- `punkte = 1 − Σ betrag`, so `Σ betrag = 1 − punkte`; `Σ betrag ≤ 1` (points never below 0).

**From the model to deductions (deterministic, in code — `evaluator/summativ.py`).** The model returns, per answered question, `completeness` and `correctness` (0–5, as the ⚡ prompt, milder for lists), `elements_total`, `elements_found`, `fehlend[]` (missing elements, keywords) and `sachfehler[]` (factual errors, short). Then:

1. Validation as in `bewertung.normalisiere` (ranges, missing numbers, `completeness 0 ⇒ correctness 0`). **Mild rule:** `correctness < 5` with an empty `sachfehler[]` is set to 5 — without a named factual error there is no correctness deduction (an incomplete but correct list only loses completeness).
2. `score = round((2V + K) / 3)` half up (the ⚡ formula), question points = `score / 5`; total deduction `d = 5 − score` fifths.
3. Split: `V = 0` (no relation to the question) → 0 points, the whole point under «Vollständigkeit». Otherwise `lv = 5 − V`, `lk = 5 − K`. If `d = 0` there is no deduction. Else `dV = round_half_up(d · 2·lv / (2·lv + lk))`, `dK = d − dV` (completeness weighs double, as in the score). So `lk = 0 ⇒ dK = 0` and `lv = 0 ⇒ dV = 0`.
4. One deduction line per kind with an amount > 0: «Vollständigkeit» with the reason «Es fehlen: …» from `fehlend[]` (or the model's sentence), «Korrektheit» with «Sachfehler: …» from `sachfehler[]`.
5. A named factual error that the rounding leaves without a deduction (e.g. V 5, K 4 → score 5) is kept as a `hinweise[]` line («ohne Abzug») for the teacher; it is not printed.
6. An unanswered question (empty, «[Antwort fehlt]») gets `werte: null` and one deduction «Vollständigkeit −1.0, nicht beantwortet»: 0 points, without a model call.

Example: 3 of 4 list items, all correct → V 4, K 5 → score 4 → **0.8**, one deduction «Vollständigkeit −0.2», none for correctness.

**Categories** — one per student and page, never per question. `prozent = punkte / max · 100`, rounded half up to a whole percent (in fifths: `floor((40·S + n) / (2n))`, `S` = points in fifths, `n` = questions), then:

| Percent (rounded) | Key | Default label |
|---|---|---|
| 81–100 | `uebertroffen` | Erwartungen übertroffen |
| 66–80 | `erfuellt` | Erwartungen erfüllt |
| 50–65 | `teilweise` | Erwartungen teilweise erfüllt |
| 0–49 | `nicht` | Erwartungen nicht erfüllt |

Edge cases are decided on the rounded value: 80.5 % → 81 → übertroffen; 80.4 % → 80 → erfüllt; 65.6 % → 66 → erfüllt; 65.4 % → 65 → teilweise; 49.6 % → 50 → teilweise; 49.4 % → 49 → nicht. A page with 0 questions has no category. The labels and limits live in **one** place, `KATEGORIEN` at the top of `evaluator/summativ.py`; every response carries them as `kategorien: [{ ab, key, text }]` and the dashboard computes its live preview from that list (it has no labels of its own). A stored record keeps the label it was saved with; `/summativ_get` recomputes `gesamt` (and the label) from the deductions on every read.

**Editing.** Per question the teacher adds, changes or removes deductions (amount 0.2–1.0 in steps of 0.2, kind, reason as text) and sees points, page points, percent and category update live before saving; «Speichern» sends the whole deduction list of that question to `/summativ_update`, which checks the invariants, sets `quelle: 'lehrperson'` on changed lines, `manuell: true`, `geaendert`, and recomputes `punkte` and `gesamt`. Shown per question: question, answer (shortened, unfold for all), model solution (folded), deductions, points. Everything that comes from drafts, the evaluator or the model goes into the DOM as text (`textContent`) or through `sanitize.js` — never as HTML.

**Print** (browser print, like `printer.js`; one A4 sheet per student, a class folder = several sheets with page breaks; only students with a record). Choice before printing: **«Nur Abzüge»** or **«Abzüge und Punkte»**, and «Kategorie drucken» (on by default). A sheet: page title (`titel` / assignment id), class, student, date of the assessment (`geaendert`, else `erstellt`); per question with deductions «Frage n» with the question and each deduction as `−0.2 · Vollständigkeit · reason`. «Nur Abzüge» prints no points and no percent anywhere and lists the questions without deduction in one closing line «Ohne Abzug: Fragen 1, 3, 4»; «Abzüge und Punkte» prints every question with «x / 1 Punkt(e)» (also those without deduction) and at the end «Total: x / n Punkte · y %». The category line («Beurteilung: Erwartungen erfüllt») only with «Kategorie drucken». `hinweise[]` are not printed.

**CSV export** (optional button «📊 CSV»): one row per student with a record: `Name; F1 … Fn (points); Total; Max; Prozent; Kategorie`, semicolons, BOM, decimal comma. It carries names: local file only.

Test: `npm run test:e2e:summativ` (fake evaluator implementing the three routes with `dashboard/modules/summativRechnen.js`), Python: `evaluator/test_summativ.py`.

## Callable functions (`europe-west6`)

| Name | Input | Output |
|---|---|---|
| `boxFormativ` | `{ assignmentId, subId, questionId, text }` | `{ status: 'success', result }` as `formativ.requestFeedback` returns; errors as `HttpsError` with `details: { code, result? }` (code table: comment in `functions/index.js`) |
| `boxFormativStatus` | `{ assignmentId }` | `{ slots, max }` as `formativ.status` returns (see below) |
| `boxKlassenanalyse` | `{ classId, assignmentId, subId, anbieter? }` | `{ status: 'fertig', id, basis }` once the analysis is stored; teachers only (see «Class analysis») |

Both require a signed-in caller whose `students/{uid}` doc exists in `(default)` and is `active !== false`. The rubric and solution are loaded on the server from `assignments`; the client only names the field and sends the text. The model request carries no name and no uid — only the pseudonym.

## Released solutions (since 13.11.2026, not deployed)

Model solutions for students, released **by class and time**. The source is the content JSON itself, so `content/` stays the single source: a question may carry `loesung` (plain text, written for students — not the teacher notes in `formativ.kontext`), the assignment carries

```
loesungFreigabe: [ { klassen: ['4pk25a'], ab: '2026-11-13T17:00:00+01:00' } ]
```

Both are uploaded with the assignment to `assignments` (teacher read only) and are **not** in the whitelisted public copy. No new collection, no new upload script: `scripts/upload-assignments.mjs`.

Callable `boxLoesungen { assignmentId }` (signed in, active roster doc): compares the roster `classId` / `classIds` (case-insensitive) with `klassen` and the **server clock** with `ab` (ISO time with a zone offset). Answer `{ frei: false }` and nothing else before the release; otherwise `{ frei: true, loesungen: { [subId]: { [questionId]: text } } }`, only questions with a `loesung`. The page (`js/loesungen.js`) draws a `<details>` «Musterlösung» under each question, as text. Withdrawing = remove `loesungFreigabe` or move `ab` into the future, upload again. Guests get nothing (no call). Tests: `npm run test:functions:unit`.

## Formative feedback: attempts, trail, overview

Since 23.10.2026 (not deployed yet) a student may ask for feedback **twice per question** (`MAX_VERSUCHE = 2` in `functions/formativ.js`, one number for all questions). The page shows every feedback the question got, and a «trail» that shows whether the feedback was used. It is never a score.

**Attempts (function).**

- **Second attempt: earlier feedback goes along (03.11.2026).** The request to formativ carries `frueher` = `[{id, status, hinweis}]` of the previous attempt (`formativ.earlierFeedback`, taken from the stored `previous.result`; real verdicts only, hint ≤ 480 characters, at most 6). No text, no name. formativ (SCHEMA §1b) then writes a hint that starts at the change and does not repeat the earlier question. The first attempt sends no `frueher`. formativ must be deployed first: the old service rejects the unknown field with 400.
- An attempt counts once its result is stored. A technical failure, a quota error or a timeout gives it back, as before.
- A further attempt needs a **changed text**: the SHA-256 of the plain text (`textHash`) must differ from the latest attempt's. Otherwise code `unchanged`, nothing is sent and nothing counts.
- While a request runs, the slot is blocked: the first one as `{state: 'pending', at}`, a further one as the stored entry plus `pendingAt`. Older than 2 minutes counts as crashed and is free again. A blocked slot answers `conflict` («wird gerade erstellt»).
- No attempt left: `already_used`, `details.result` = the latest result.
- Stored shape: the latest attempt stays flat in the entry (as before, so readers of `result`, `gesendet` … keep working), earlier ones move to `frueher[]`. An entry written before 23.10.2026 is attempt 1 and has a second one left. Nothing is migrated.

Error codes added to the table in `functions/index.js`: `unchanged` → `failed-precondition`; `conflict` (now also for a running request) → `aborted`.

**Status (`boxFormativStatus`).** `{ max, slots: { [slotKey]: slot } }`, slot one of:

```
{ state: 'pending', at }                                     // first request running
{ state: 'done', at, result, versuche: [{ at, result }], pending?: true }
```

`at`/`result` are the latest attempt (what pages before 23.10.2026 read); `versuche` holds all of them, oldest first, at most `max`. Only `at` and the public `result` leave the function — no `gesendet`, no hash, no pseudonym.

**Trail (`js/formativ-trail.js`, used by the box, the overview and nothing else).** Per criterion (`kriterien[].id`), comparing the first and the latest attempt that have criteria (an attempt with `zustand: 'nicht_verfuegbar'` is skipped). Order `fehlt < teilweise < erfuellt`; `nicht_beurteilbar` has no rank.

| Mark | Rule | Shown as |
|---|---|---|
| `direkt` | first attempt `erfuellt` | ● green |
| `verbessert` | latest `erfuellt`, first not | ● green with ↑ |
| `besser` | latest ranks above first, not `erfuellt` | ◐ with ↑ |
| `offen` | anything else | ○ |

The marks are counted per question and per page, never added into one number, never weighted, never compared with other students, never sent anywhere (the progress message carries the counts to the host page only, see there). `verbessert` is shown as prominently as `direkt`: using the feedback is the point. A question with no feedback yet has no marks; the overview lists it as «noch keine Rückmeldung».

**Box (`js/formativ.js`).** The latest feedback open, earlier ones folded below it («1. Rückmeldung»); in the latest, each criterion shows its change (`✗ fehlt → ◐ teilweise`). Button «Rückmeldung holen (1 von 2)» → «Zweite Rückmeldung holen» → disabled «Beide Rückmeldungen erhalten». After a new feedback the box posts `{ type: 'formativ-neu', assignmentId, subId, questionId }` on `BroadcastChannel('lmsbox-formativ')` (browser-local, same origin, ids only).

**Overview (`rueckmeldungen.html`, `js/rueckmeldungen.js`).** All feedback of all LMS boxes on one host page, in page order. publish.js opens it in a side panel:

```
rueckmeldungen.html?parent=<host origin>&items=<JSON [[assignmentId, subId, sectionTitle?], …]>
```

- `items`: at most 40 entries; `assignmentId`/`subId` 1–500 characters, `sectionTitle` at most 200 (the `###` heading above the iframe, for grouping only). Anything else is dropped.
- The page reads `publicAssignments` (question texts, which questions have formativ) and `boxFormativStatus` once per distinct `assignmentId`. Nothing is written. It shares the LMS Box login like the other frames of the host site; a guest sees a sign-in link, an account without roster doc «nur für Lernenden-Konten».
- Shown: on top the counts of the trail for the whole page; per section and question the question text, the marks, the latest feedback and the earlier ones folded; questions with formativ but no feedback as «noch keine Rückmeldung». All text from Firestore goes into the DOM as text (`textContent`), never as HTML.
- It listens on `BroadcastChannel('lmsbox-formativ')` and reloads the status of that assignment.
- «Zur Frage» posts `{ type: 'lmsbox-rm-goto', index }` (`index` into `items`) to the parent, under the same origin rules as the progress message (`?parent=` from the list, never `"*"`). Without an allowed parent the page works on its own and shows no «Zur Frage».
- publish.js handles `lmsbox-rm-goto` only from `https://allgemeinbildung.github.io` and only from its own overview iframe. It sends no feedback text into the host page: it passes ids in, an index comes back.

## Teacher Live View: class overview (`dashboard/modules/overview.js`)

Since 30.10.2026 (branch `liveview-uebersicht`, not deployed): the Live View opens with the teacher's classes as tiles (class id, number of students from the roster) and, for the chosen class, a matrix: rows = students, columns = assignments (chapters) of which at least one class member has a draft. No rule change: it reads only what the teacher may already read (`drafts`, `assignments`, `formativUsage`).

- **Data, no extra reads for progress.** The cells come from the draft documents the class listener of `dashboard/modules/api.js` already holds (asked for by the uids of the roster, never by the `classId` a draft carries) and from the question lists of `assignments` (kept by the existing listener, `shapeOf`: ids, 120 characters of question text, whether `formativ` is offered; no solutions). A cell is `none` (no characters written), `started`, or `done` (every question of the published assignment has ≥ 15 characters of plain text, the «bearbeitet» rule of `js/progress.js`). Answer text is measured, never shown in the matrix.
- **Rückmeldungen.** One query `formativUsage where uid in [≤ 30 uids]` per chunk of the class (not one `get` per student and chapter), read once when the class is opened and again on «Aktualisieren». Per cell: attempts used (`frueher[]` + the latest, `nicht_verfuegbar` skipped) and the trail marks of `js/formativ-trail.js` (`criterionMarks`), counted, never added into one number, never turned into a grade. Entries from before 23.10.2026 (one flat attempt, no `frueher`) count as one attempt. If the query fails, the matrix works on drafts alone and says so.
- **Drill-down.** A column header or a cell sets `#assignment-select` (the dropdown stays in the page as the state of the detail view, visually hidden) and the existing detail view renders; a cell also opens that student's card. The detail view shows, per question, «n Rückmeldungen geholt · Spur: …» above the feedback texts. «← Übersicht» returns.
- Names (roster, runtime), assignment ids, titles and question texts go into the DOM as text only. Nothing is stored; nothing is sent anywhere.
- Test: `npm run test:e2e:uebersicht`.

## Class analysis (`klassenanalysen`, `functions/klassenanalyse.js`)

Since 08.11.2026 (Spielfeld pilot, **live since 08.11.2026**: functions `boxKlassenanalyse` and `boxKlassenanalyseAuto`, rules, «Spielfeld 2.1» with `klassenanalyse: true`, pages on `main`): a language model reads the answers of one card (= one sub-assignment) of one class and writes an analysis for the teacher — patterns, groups, individual students, a check of the formativ feedback, what works. No grade, no ranking, no judgement of persons (forbidden in the prompt).

**Provider.** Two paths, for the pilot's comparison:

| `anbieter` | Where | Model (parameter) | Call |
|---|---|---|---|
| `infomaniak` (default, `KLASSENANALYSE_ANBIETER`) | Infomaniak AI Tools, Switzerland | `KLASSENANALYSE_MODELL_INFOMANIAK`, default `Qwen/Qwen3.8-27B-FP8` with `reasoning_effort: medium` (since 08.11.2026, decision Pietro after the measurement below; before: Gemma 4 with `high`); the teacher may pick another model of the list `INFOMANIAK_MODELLE` in `functions/klassenanalyse.js` (callable field `modell`, anything else is `invalid-argument`) | `POST https://api.infomaniak.com/2/ai/{INFOMANIAK_PRODUKT}/openai/v1/chat/completions`, secret `INFOMANIAK_API_TOKEN`, `stream: false`, `response_format: json_schema` (strict) |
| `gemini` | Google Gemini API, outside Switzerland | `KLASSENANALYSE_MODELL_GEMINI`, default `gemini-3.8-flash` | `generateContent` with `responseSchema`, secret `GEMINI_API_KEY` |

The automatic run uses the default. The teacher may pick another model for one run (callable fields `anbieter`, `modell`); the page says next to the button where the answers go. Same input, same prompt, same checks on both paths. Every run is also kept on its own in `klassenanalysen/{analyseDoc}/laeufe/{ms}-{anbieter}` (`analyse, verworfen, basis, erstellt, dauer_ms, ausloeser, anbieter, modell, model_version, response_id, tokens`), teacher reads, so that runs of both providers on the same card can be compared; the main document holds the latest. Infomaniak's `tokens.ausgabe` includes the thinking tokens (OpenAI counting, that is what is billed), Gemini's does not (`denken` separate).

Infomaniak commits by contract not to train on the data and to process it in Switzerland; it keeps request contents «temporarily for the duration necessary to process» and logs metadata (formativ `INFOMANIAK.md` §6). «Not stored at all» is not documented. The analysis itself is stored in `lmsbox` (Zurich).

**Completed.** A student completed a card when every question of the sub-assignment has a non-empty answer (`istAntwort`: a string, not blank, not `<p><br></p>`), with or without feedback. Counted over the uids of the class roster (`students` with `classIds` containing the class, or `classId` when `classIds` is empty), never over the `classId` a draft carries.

**When it runs.**

- Automatically (`boxKlassenanalyseAuto`, Firestore trigger `onDocumentWritten` on `drafts/{id}` of `lmsbox`, `europe-west6`), only for assignments with `klassenanalyse: true` in the content (set by spielfeld's `render/export_lmsbox.py` for «Spielfeld 2.1»). A draft write that leaves its card completed starts a check for each class of the student (roster): at 5 completed, then again at 8, 11, 14 … (`stufe(n)` must be higher than at the last analysis), at most once per card and 10 minutes. A threshold reached inside the 10 minutes is taken by the next completed draft write after them.
- By the teacher (`boxKlassenanalyse`, callable, claim `role == "teacher"`, otherwise `permission-denied`): «Klassenanalyse erstellen» / «Neu analysieren» for any assignment, from 5 completed (`failed-precondition` / `zu_wenige` below), not twice within a minute (`pause`).
- Lock: a transaction sets `state: 'laeuft'`; while a run is going (younger than 6 minutes) no other starts (`aborted` / `laeuft`). Afterwards `state: 'fertig'` with the analysis, or `state: 'fehler'` with `fehler{code, at}` — the previous analysis then stays.

**What goes to the model** (either provider; JSON schema, temperature 0.2):

- the card: its title (the `subId`), and from the rubric's `kontext` (spielfeld's briefing) the sections THEMA, KERN, GESICHERTE FAKTEN, the model answer (SICHTWEISEN) and LEICHT VERWECHSELT; without `kontext` the model answer from `solution`;
- per question: text and rubric (`id, label, erwartung, niveau`);
- class counts: size, started, completed;
- per student who completed the card: a pseudonym `L01` … — shuffled anew for every run — and per question the current answer as plain text (at most 1500 characters), the number of feedbacks, per criterion the status of the first and of the latest feedback, and the hint of the latest.
- **Never:** names, uids, e-mail addresses, `classId`, timestamps, `pasteEvents`, other cards, formativ's pseudonym. Every name part (≥ 3 letters) of every student of the class is replaced by `[Name]` in answers and hints before sending. The mapping pseudonym → uid stays in the function.

**What comes back** (German, «Sie» to the teacher): `lage` (2–3 sentences); `muster` (≤ 4: `titel, beschreibung, kriterien[] ("<questionId>/<criterionId>"), fragen[], lernende[], belege[{lernende, zitat}], plenum_impuls`); `gruppen` (≤ 3: `ziel, lernende[], auftrag`); `einzelne` (≤ 6: `lernende, beobachtung, naechster_schritt`); `rueckmeldung_check` (`lernende, frage, kriterium, problem: zu_mild | zu_streng | irrefuehrend | loesung_verraten, begruendung`); `gelungen` (≤ 4: `beschreibung, lernende[]`). Checked in the function before it is stored: a pseudonym that was not in the input is dropped (an element that names only such a person is dropped whole); a quote must stand verbatim (whitespace aside) in that person's answer and be at most 120 characters, otherwise the quote is dropped; unknown question or criterion ids are dropped. The counts go to `verworfen`. Pseudonyms become uids; a pseudonym in free text becomes `{{uid:<uid>}}`, which the pages show as the roster name.

**Cost.** `anbieter`, `model_version`, `tokens` and `response_id` are stored with every run so that `scripts/kosten-bericht.mjs` can count them later (not yet read there). Measured 08.11.2026, fictional class (20 students, card W-20, 3 questions, about 14 400 input tokens), six planted feedback errors (2 too mild, 2 too strict, 2 giving the solution away):

| Model | Output tokens billed | Time | Planted errors found | Cost per analysis |
|---|---|---|---|---|
| Gemma 4 31B, Infomaniak, thinking `high` | 3 350 | 48 s | 4 of 6 | CHF 0.004 |
| Gemma 4 31B, thinking `low` / `medium` | 2 900–3 700 | 40–60 s | 2–4 of 6 (varies) | CHF 0.004 |
| Gemma 4 31B, thinking off | 1 450 | 21–24 s | 1 of 6 | CHF 0.003 |
| `gemini-3.8-flash` | 4 050 (incl. 1 600 thinking) | 30–44 s | 6 of 6 | USD 0.026 (from 2027: 0.05) |
| `gemini-3.1-pro-preview` | 5 100 (incl. 2 700 thinking) | 39–51 s | 6 of 6 | USD 0.09 |

All runs gave valid JSON, nothing was dropped by the checks, and all found the same three patterns of the card.

The other Infomaniak models, same data and planted errors, 08.11.2026. `reasoning_effort` is the one each model accepts (Qwen 3.8 knows only `low`, `medium`, `xhigh`; Ministral and Apertus get none). Price in CHF per 1 million tokens, input / output.

| Model (`INFOMANIAK_MODELLE`) | Effort | Found (wrong) | Time | Output tokens | Dropped by the checks | CHF per analysis | Price |
|---|---|---|---|---|---|---|---|
| `google/gemma-4-31B-it` | high | 4, 2, 2 of 6 in three runs (0) | 39–55 s | 3 000–3 350 | 0 | 0.004 | 0.20 / 0.40 |
| `Qwen/Qwen3.8-27B-FP8` (default) | medium | 6, 6, 6 of 6 in three runs (0) | 34 s | 9 200–10 000 | 0 | 0.035 | 0.40 / 3.00 |
| `Qwen/Qwen3.5-397B-A17B-FP8` | high | 4 of 6 (0) | 95 s | 7 800 | 0 | 0.040 | 0.80 / 3.60 |
| `moonshotai/Kimi-K2.6` | high | 4 of 6 (0), each case repeated (now kept once) | 158 s | 15 100 | 0 | 0.056 | 0.60 / 3.00 |
| `mistralai/Mistral-Small-4-119B-2603` | high | 2 of 6 (8 false alarms) | 101 s | 8 800 | 6 quotes, 6 question ids | 0.010 | 0.20 / 0.75 |
| `mistralai/Ministral-3-14B-Instruct-2512` | — | 1 of 6 (1) | 49 s | 3 600 | 1 pseudonym | 0.006 | 0.30 / 0.40 |
| `swiss-ai/Apertus-v1.5-70B` | — | 0 of 6 | 37 s | 2 400 | 7 quotes, 4 criteria | 0.016 | 0.70 / 2.50 |

With `reasoning_effort: high`, Apertus wrote until the token limit (16 000) and the run was unusable.

**Pages.** `dashboard/modules/klassenanalyse.js` draws the analysis for both teacher pages and starts the callable; all text goes in as text. `dashboard/spielfeld.html`: class view one compact box per due card above «Im Plenum aufgreifen», card view the whole analysis on top; below the threshold «Analyse ab 5 Abgeschlossenen (x/5)». `dashboard/liveview.html`: a panel above the detail view for the chosen assignment, with a choice of sub-assignment.

Tests: `npm run test:klassenanalyse` (fake model, no emulator); the rule in `test/rules.test.mjs`; emulator walk-through: `functions/test/fake-gemini.js` on port 5149 (`GEMINI_BASE_URL` in `functions/.env.local`, read only under the emulator) and `scripts/seed-spielfeld.mjs`.

## Spielfeld liveview (`dashboard/spielfeld.html`)

Generated, not edited by hand: `python render/build_liveview_demo.py data/lb_2_1.json --box <lms_box app>` in the repo spielfeld (same logic as the simulation on spielfeld.web.app/liveview). Teacher sign-in through `js/api.js` (claim `role == "teacher"`), class from the roster, then reads `drafts` (`uid in` the roster's uids and `assignmentId`), `formativUsage` and `pasteEvents` (same filter), `assignments/{doc}` (only for `klassenanalyse`) and `klassenanalysen`. Writes nothing except through `boxKlassenanalyse`. «Wir sind in Lektion k» is kept per class in `localStorage` and steers «fällig», «Abholen» and «Bereit»; the data always show the current state («Neu laden»). No grades, no ranking.

## Cost report (`scripts/kosten-bericht.mjs`, teacher only, local)

Since 23.10.2026 (not deployed): what the feedback costs, per student, per question and per model. Three sources, joined by formativ's `request_id`:

| Source | What | Where |
|---|---|---|
| `formativUsage` | who asked which question when: `request_id` of every attempt (`frueher[]` and the latest) and of every failed try (`ausfaelle[]`) | `lmsbox`, read with the Admin SDK |
| `formativ_verbrauch` | per `request_id`: model, provider, tokens, the amount OpenRouter charged (`usage.cost`) | formativ's database (repo `formativ`, `VERBRAUCH.md`), read with a read-only role |
| `gemini-verbrauch.jsonl` | one line per Gemini call of the local evaluator: model version, tokens, assignment, class, student name | `.secrets/kosten/`, written by `evaluator/evaluator.py` |

- Names come from `students/{uid}` at run time; they are never written to Firestore or to formativ. Gemini lines are matched to a student by the name the evaluator logged.
- Gemini reports tokens only. The amount comes from `scripts/kosten-preise.json` (dated price periods, checked against Google's price page; the model version Gemini reports picks the row). formativ needs no price table.
- An amount that is not known is counted as «ohne Betrag», never as 0. The average per request counts only requests with an amount.
- Output: `kosten.html` and CSV files (semicolons, BOM, for Excel) in `.secrets/kosten/bericht-<date>/`. The script refuses an output folder or a key inside a repository. The report carries names: open locally only, never publish it (Router §4).
- formativ rows that no LMS Box request points to (other callers of the same instance such as bbw-hko, or ids that were not kept) are shown as «keiner Person zugeordnet»; `--origin` limits them to the LMS Box.
- Test: `npm run test:kosten`.

## Client (`js/firebase.js`)

One module initialises the app and exports `auth`, `db` (database `lmsbox`), `rosterDb` (`(default)`), `functions`. It also exports `app` and `emulator` (`{host, ports}` or null) for `dashboard/modules/firestore.js`. No other module imports the Firebase SDK URLs directly.

Additive for the HKO parallel system (contract: `HKO.md`, "Phase P1 — Vertrag" §7): `js/firebase.js` also exports `namedDb(databaseId)` (a further named database, Firestore Lite, created on first call and cached per id; only `js/hko/api.js` calls it, lms_box pages never do), and `js/auth.js` exports `registerSaver({ flush, hasUnsaved, hasUnsynced, suspend, resume, close })`, which the logout coordination asks in addition to `renderer.js`; with nothing registered the behaviour is unchanged.

Additive for the self-test: `js/auth.js` also exports `showLoginDialog({ closable })` and `closeLoginDialog()`, used by `js/kurztest.js` and `js/rueckmeldungen.js` only.

**Look per host site (25.10.2026).** `index.html` sets `html.embedded` in any iframe and, additionally, `html.heft` when the parent's origin (`location.ancestorOrigins[0]`, else the referrer's origin) is `https://zh.abu-hko.ch`, or when the address carries `look=heft` (local tests). `html.heft` is appearance only (`css/styles.css`, block «Heft look»): Heft type and petrol accent, no `#sub-title` (the callout above names the task), a one-line `#guest-banner`, a small secondary PDF button, no scrollbars of `#assignment-container` (the host sizes the frame from `lmsbox-height`). Behaviour, data and messages are the same with and without it; on `lehrmittel.aburossi.ch` nothing changes.

## Single sign-on from the Lernportal (`js/sso.js`, callable `boxSsoToken`)

A browser keeps a Firebase session per origin (and, in an iframe, per host page), so a student who is signed in at `bbw.aburossi.ch` is a guest here. Since 23.10.2026 «Mit dem Lernportal anmelden» (banner and login dialog) takes the Lernportal login over, without typing the password again:

1. `js/sso.js` opens a window (`window.open`, from the click) on `https://bbw.aburossi.ch/lmsbox-sso?origin=<own origin>&state=<32 hex>`.
2. That page (**in the Lernportal repo**: `CoSch-sandbox/apps/lms-firebase/src/pages/lmsbox-sso.astro`) checks the Lernportal login; without one it shows a username/password form. Then it calls `boxSsoToken` and posts `{ type: 'lmsbox-sso', state, token }` (or `{ …, state, error: 'forbidden' | 'unavailable' }`) to `window.opener`, only to `origin`, and closes itself.
3. `js/sso.js` accepts the message only if `event.origin` is the Lernportal's origin, `event.source` is the window it opened, and `state` matches; then `signInWithCustomToken`. The auth state changes, `authenticate()` reloads the page as for any sign-in.

- `origin` is checked by the Lernportal page against `https://allgemeinbildung.github.io` (plus `http://localhost:*` / `http://127.0.0.1:*` while the page itself runs locally); the token goes nowhere else. `?portal=` on a local `js/sso.js` names a local stand-in for tests; on the real host it is ignored.
- `boxSsoToken` (no input, output `{ token }`): the caller must be on the roster (`caller()`), signed in with the password provider and an address ending `@lernende.bbw.ch`; teachers and everybody else get `permission-denied`. It returns `createCustomToken(uid, { lmsboxSso: true })` — the same uid as at the Lernportal, so drafts, feedback and the roster join are unchanged. No name, no address leaves it.
- The session's provider is `custom`. `isSchoolAccount()` (both rules files) therefore accepts **either** the password sign-in with the school address **or** `sign_in_provider == 'custom'` with `token.lmsboxSso == true`. Only this function can sign such a token. The client reads `user.email` as before; Auth fills it from the account.
- The function needs the right to sign tokens: its runtime service account must hold `roles/iam.serviceAccountTokenCreator` on itself (once, `gcloud iam service-accounts add-iam-policy-binding`). A new callable also needs `allUsers` as invoker (see CLAUDE.md, «Stolperstellen»). Without either, the window reports `unavailable` and the dialog points to the password form, which stays.
- A popup needs a click: it cannot run silently on page load. A blocked window is reported (`blocked`); a window the student closes says nothing.
- Test: `npm run test:e2e:sso` (stand-in portal on a second origin, real function and rules in the emulators); the real Lernportal page is not run there.

## Self-test bridge (`kurztest.html`, `js/kurztest.js`)

publish.js on `https://lehrmittel.aburossi.ch` embeds `kurztest.html?parent=<its origin>` below the self-test of a unit. The page shows one line (signed out: offer to sign in; signed in: for whom it saves; a failed save says so). It reuses the login of the LMS Box (the iframes of one host site share it) and writes `quizProgress` with Firestore Lite. No roster read.

Messages (`postMessage`, type prefix `kurztest-`):

| Direction | Type | Data |
|---|---|---|
| bridge → page | `kurztest-ready` | `{ signedIn, acct }` |
| page → bridge | `kurztest-load` | `{ unit }` |
| bridge → page | `kurztest-state` | `{ signedIn, acct, unit, record: { last, hard } \| null }` — again after every sign-in or sign-out |
| page → bridge | `kurztest-save` | `{ unit, record: { last, hard } }` |
| bridge → page | `kurztest-saved` | `{ unit, ok, code? }` |

- `signedIn` is true only for a password sign-in with `@lernende.bbw.ch` (what the rules let write). `acct` is the first 12 hex characters of SHA-256(uid), or null; the uid itself never leaves the bridge.
- The bridge accepts `?parent=` only from its list (`https://lehrmittel.aburossi.ch`; any `http://localhost:*` / `http://127.0.0.1:*` origin only while the bridge itself runs on a local host). It handles a message only if `event.source === window.parent` and `event.origin` is that parent, and it posts only to that origin, never to `"*"`.
- publish.js handles a message only if `event.origin === "https://allgemeinbildung.github.io"` **and** `event.source` is its own bridge iframe: other repos on that origin (mindmap, podcasts …) share it.
- Merge in publish.js: a run done while signed in carries `acct` in localStorage. Same account: the run with the later `last.date` wins as a whole (`last` and `hard` together, no union), a newer local run is uploaded. Another account or a guest run: the account's record replaces it; a guest run is never uploaded (like guest answers).

## Progress message (`js/progress.js`)

The student page tells its host page how much was written, so that publish.js («Lernansicht») can tick a section off. `{ type: 'lmsbox-progress', assignmentId, subId, lengths: number[], acct: string | null }`, sent once after the editors are built and again 600 ms after each change.

- `lengths` has one entry per question: the length of the trimmed plain text. Never the text itself, no name, no uid. `acct` is the first 12 hex characters of SHA-256(uid) for a signed-in student, null for a guest (same tag as the self-test bridge), so publish.js drops ticks that belong to another account on a shared computer.
- The page posts only to the host page's own origin (`location.ancestorOrigins[0]`, else the referrer's origin, else `?parent=`), and only if it is one of the Publish sites `https://lehrmittel.aburossi.ch` or `https://zh.abu-hko.ch` (since 25.10.2026, the unit pages of abu-hko-zürich; same publish.js checks) or a local `http://localhost:*` / `http://127.0.0.1:*` origin while the page itself runs locally. Never `"*"`. Without such a host page nothing is sent.
- publish.js handles the message only if `event.origin` is `https://allgemeinbildung.github.io` **and** `event.source` is one of the section's own `lms_box` iframes. A section counts as written when every question has at least `MIN_CHARS` (15) characters.
- Optional `formativ: { direkt, verbessert, besser, offen, ohne }` (integers 0–50): the trail counts of this sub-assignment (see «Formative feedback»), `ohne` = questions with formativ but no feedback yet. Absent when the sub-assignment has no formativ or the status could not be read. Counts only, nothing else about the feedback. The Lernansicht shows them for the current step and keeps them with the «written» marks in localStorage, per account.
- The height message (`lmsbox-height`, `js/embedHeight.js`) is older and still posts to `"*"`; it carries a number only.

## Theme message (`js/theme.js`)

Publish is dark on a dark device, the page in the `lms_box` iframe cannot read that, so the host page tells it. The page sends `{ type: 'lmsbox-theme-request' }` (once at start, again on `load`) and publish.js (block «Theme der LMS-Box») answers `{ type: 'lmsbox-theme', theme: 'dark' | 'light' }` to the asking frame, and to every `lms_box` frame whenever `body.theme-dark` changes.

- Result: `html[data-theme="dark"]` (`css/styles.css`, `css/hko.css`). Light is the default and the fallback: no host page, no answer, another host, the Heft look. The last answer is kept in `localStorage` (`lmsbox-theme`) of the page's own origin so the next frame paints without a flash. `?theme=dark|light` forces a look for local tests.
- Embedded, the page is transparent on the callout: text turns light, everything with its own light surface (answer fields, feedback panel, notes, dialogs) stays a light card with dark text. Meaning is never carried by the theme.
- Origins like the progress message: the page posts only to `https://lehrmittel.aburossi.ch` (or a local origin while it runs locally), never `"*"`, and accepts the answer only from that origin and from `window.parent`. publish.js accepts the request only from `https://allgemeinbildung.github.io` and answers to that origin. `zh.abu-hko.ch` is not on the list. Nothing but the word `dark` or `light` travels.

## Mindmap editor (`js/mindmap.js`)

The mindmaps embedded in the vault come from another repo on the same origin: `allgemeinbildung.github.io/mindmap/index.html?mindmap=<mapId>` (`github.com/allgemeinbildung/mindmap`). That page draws `maps/<mapId>.json` (the teacher's skeleton) and, behind a ✏️ button, lets a signed-in student add own branches with the keyboard. It imports `../lms_box/js/mindmap.js` (same origin, so it shares the LMS Box login on the same host page) and never the Firebase SDK directly.

`js/mindmap.js` exports `onAccount(cb)` (`cb({ canSave, email })`, again after every sign-in or sign-out), `loadMap(mapId)` (the parsed `nodes` or null), `saveMap(mapId, data)`, `showLogin()` and `logout()`.

`mapId` is the `mindmap` query parameter verbatim (a step file such as `4.3 Gesundheit und Sucht_2`), or, in unit mode, the `unit` parameter. `nodes` is JSON:

```
{ v: 1, add: [ { at: [text of root, …, text of the teacher node], nodes: [ { t, c: [ … ] } ] } ] }
```

Only the student's branches are stored, each list hung under the teacher node whose path of texts is `at`. Teacher nodes cannot be edited or removed, and a student's nodes come after the teacher's children. A branch whose `at` no longer exists (the skeleton changed) is shown under the root. Client limits: at most 200 own nodes, 120 characters each, depth 6. What is read is checked again before it is drawn: anything that does not fit the shape is dropped, and the text goes into the diagram quoted, never as Mermaid syntax.

**Guests** (nobody signed in, since 21.10.2026): the editor works the same, but the map is kept in this browser only, in `localStorage` under `lmsbox-mindmap-gast:<mapId>` of the mindmap origin (partitioned by the host site). It is never written to Firestore and never sent anywhere, and after a sign-in the page reloads and shows the account's map; the guest map is not taken over (as with guest answers). Frames only take over broadcasts from the same kind of session (`who`: the account's address, or null for a guest). A signed-in account that is not a school account still cannot edit.

Before ✏️ opens the editor, the page reads the document again. After each save it sends the map to the other frames of the same map (`BroadcastChannel('lmsbox-mindmap')`, browser-local), which take it over unless they hold unsaved changes themselves. A save writes the whole map, so this keeps an old copy from overwriting newer branches.

**Unit mode** (`?unit=<id>&skel=<a|b|…>&mode=pad|preview|button&parent=<origin>`), set by publish.js on lehrmittel.aburossi.ch: one map per unit for the whole page. `unit` is the Publish page, defined as `unit` under «Ids» (the same id the self-test uses). The skeleton is the first map in `skel` that exists, cut to the root and its main branches. `pad` is the notepad in a side panel (editor always open), `preview` a read-only picture of the student's map in place of a step map, `button` only a button there (no account, no read). In use since 21.10.2026 (publish.js, all pages under `ABUlehrmittel/`, not the HKO pages): `pad` and, in the callouts, a button «Meine Mindmap öffnen» that publish.js puts into the callout title itself; the step frame is hidden and set to `about:blank`. `preview` and the page's own `button` mode stay available (`?mm=preview` in publish.js). The page posts `{ type: 'mindmap-open' | 'mindmap-close', unit }` to its parent, only to `https://lehrmittel.aburossi.ch` (or a local origin while it runs locally), never to `"*"`; publish.js handles them only from the origin of the mindmap page and from its own frames. Saved maps of the step files stay where they are and are not merged into the unit map.

On `localhost` / `127.0.0.1` it connects to the **emulators** by default. Live data from a local page needs the explicit query parameter `?live=1`. Reason: a local click-through must never write into production.

SDK from `https://www.gstatic.com/firebasejs/<pinned version>/…` as ES modules. No build step, no bundler.

`js/firebase.js` loads **Firestore Lite** (no streaming connections, no `onSnapshot`, no offline queue). Reason: several iframes of the student page on one host page, each with two databases, exhaust the browser's per-host connection limit with the full build, and a frame then waits a minute for its drafts. Do not switch it back without re-running `npm run test:e2e:student`. The teacher dashboard is a single page and may load the full Firestore build in its own module for live listeners.

## Mindmap print view (`dashboard/mindmaps.html`, teacher only)

**Decision Pietro, 30.10.2026.** The teacher may read the unit mindmaps of the learners of their classes, for one purpose: to print them **for the learners' own use** as permitted material in a Lernkontrolle (first case: 4PK25a, chapters 8.1 and 8.2, Lernkontrolle 13.11.2026; permitted are mindmaps, at most 2 A4 pages per learner). Not for grading, not for a live view, not for statistics. Any other use is a decision of its own.

What the rules allow: `get` on `mindmapDrafts/{mapDoc}` for a token with `role == "teacher"` (the same check as for `drafts`). No `list`, no query, no write, no delete. Rules cannot read the roster, so they cannot limit the teacher to their own classes; the page does that by asking only for the uids of the chosen class.

The page (opened from the Live View, button «🧠 Mindmaps drucken», `mindmaps.html?klasse=<classId>`):

- Same teacher login as the Live View. Classes and names come from `students/{uid}` in `(default)` at run time (`dashboard/modules/api.js`, the only data module); nothing is written anywhere, nothing is cached, no name goes into `lmsbox`.
- The teacher picks a class and one or more units. A unit is the `unit` id under «Ids» (the Publish page, e.g. `ABUlehrmittel/08 Konsum und Wirtschaft/8.1 Kaufvertragsarten Teil 2`); the list comes from `dashboard/modules/mindmapUnits.js`, generated from the vault by `scripts/mindmap-units.mjs`. A Publish address pasted into the free field is turned into the same id.
- Per roster uid and unit exactly one `getDoc` of `mindmapDrafts/${uid}__${enc(unit)}`. A document whose `uid` or `mapId` does not match what was asked for is treated as missing.
- Skeleton as in unit mode: the first of `maps/<note>_1.json`, `maps/<note>_1_1.json`, `maps/<note>.json` from `https://allgemeinbildung.github.io/mindmap/` that exists, cut to the root and its main branches (`<note>` = last segment of the unit). Without a skeleton the root is the unit's name and the main branches are taken from the `at` paths.
- `nodes` is untrusted and is checked exactly like the mindmap page does (`v === 1`, `add` a list, at most 200 own nodes, 120 characters, depth 6, unknown `at` → under the root). Every text — names, teacher nodes, own nodes — goes into the DOM with `textContent`. No HTML, no Mermaid, no `innerHTML` with data.
- Output: one sheet per learner and unit, A4 landscape, name, class, unit and the date of the last save on every sheet. The map is drawn as boxes (root, one box per main branch, the learner's branches as nested lists, own nodes marked). The font shrinks from 12 pt to 7 pt until the map fits one page; only then it is split onto two pages. With several units the sheets are sorted by learner. At the end one page lists the learners without a map and those whose map has no own branch. The browser's print dialog makes the PDF; the page sends nothing.
- On screen only (not printed): counts, and a warning for every learner whose sheets exceed 2 pages in total (the limit of the Lernkontrolle).
- A local page uses the emulators like every other page here (`?live=1` for real data). The printed sheets and any PDF carry names: keep them local, never publish them (Router §4).
- Test: `npm run test:e2e:mindmaps` (fictive accounts, skeletons served by the test).
