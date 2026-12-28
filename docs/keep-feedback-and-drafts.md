# Keep usable feedback and unsent drafts

**Status:** Approved by the owner on 2026-12-28, as two pull requests: sections 1 and 2 first, then section 3. Written against `origin/main` at `2fc1eb5`.

## Why

Three problems make a visitor lose work or pay for feedback they never see:

1. **Long behavioral answers can fail with real Gemini feedback.** The instruction tells Gemini to copy the whole answer into `suggestedAnswer`. That field is limited to 3,000 characters, but an answer can have 10,000. A response that follows the instruction for a longer answer fails validation. The app never shows this copy: it replaces it with a fixed message.
2. **One imperfect quote discards the whole evaluation.** A curly apostrophe or a collapsed line break in one quote rejects everything. The visitor sees an error, and a retry is another request on their key.
3. **Refreshing `/practice` erases unsent text without warning.**

Evidence: problems 1 and 2 were reproduced with simulated provider responses, and problem 3 on the public site. A saved benchmark run also lost one evaluation to the quote check. How often live Gemini causes 1 or 2 is not known. The longest answer in the saved benchmarks is 670 characters.

## What changes

### 1. Behavioral feedback no longer copies the answer

- For behavioral questions and their follow-ups, the instruction asks for the short fixed text `No rewrite.` in `suggestedAnswer`. It still forbids adding facts, outcomes or a narrative, and still sends requests for missing facts to `nextSteps`.
- For these questions the app ignores the returned `suggestedAnswer`, whatever it is (too long, missing or `null`), **before** the first schema check. The response is checked twice today, once when it is parsed and once when the attempt is built, so both must know the question's track. The app then stores today's fixed "No automatic personal-story rewrite" message. A model that still copies a long answer no longer causes a rejection, provided the response finished.
- Technical questions keep the current instruction, limits and validation.
- The instruction change gets a new prompt version, `question-aware-v5.1-short-behavioral`. (`v6` and `v7` were unreleased experiments.) Feedback saved under older versions still opens.

The answer limit (10,000 characters), the output limit (4,096 tokens), the model, the thinking level and the response schema sent to Gemini stay the same. No automatic retry is added.

### 2. A bad quote removes only what depends on it

**Matching.** Handle blank quotes first (below). Then look for the quote exactly as today. If that fails, look again while ignoring only:

- curly versus straight quotation marks: `‘` and `’` match `'`; `“` and `”` match `"`;
- the length and kind of whitespace, including line breaks, and whitespace at either end. A run of whitespace matches another run, never nothing.

Letter case still matters, because `O(n)` and `o(n)`, or `MB` and `Mb`, mean different things. Everything else must match too. The app stores and shows **the candidate's own text** from the first matching place in the submitted answer, never Gemini's version.

**Blank quotes.** A whitespace-only criterion quote is stored as an empty string, which stays valid as today. A whitespace-only retry quote does not match. A blank strength quote still breaks the schema, as today.

**When a quote does not match:**

| Where | Result |
| --- | --- |
| Strength | Remove that strength. If none are left, hide the "What to build on" heading. |
| Criterion | Show it as `not-assessable`, with no quote and this text: "This rating was left out because it couldn't be checked against your answer." |
| Any retry change | Remove the **whole** comparison, including its summary and next focus, because both can repeat the bad claim. The existing next-step fallback supplies the retry cue. |

- Also remove the whole comparison if a change claims an improvement or regression from identical text. Check this on the candidate's restored text, ignoring the same whitespace and quotation-mark differences as matching does. A change from `I’m` to `I'm` is not an improvement.
- When anything is removed or replaced this way, add one line to **Limits**: "Some feedback was left out because it couldn't be checked against your answer." Limits holds at most four entries, so if there are already four, this line replaces the last one.
- On a first attempt or an unchanged answer, the comparison is cleared before any quote check, as today. Clearing it for that reason does not add the line, but a removed strength or criterion still does. A bad content-accuracy quote on a behavioral question does not add it, because the app always replaces that criterion.
- The message for a missing comparison currently always says "An unchanged answer does not demonstrate improvement." Show that sentence only when the two answers are loaded and are the same apart from whitespace. If both are loaded and differ, show: "No model comparison is available for this retry. Compare the submitted answers above." If the earlier answer is not loaded, show only the first of those sentences.
- Show the quotes with the candidate's own line breaks and spacing.

**Still reject the whole evaluation when:**

- the response is blocked, unfinished, not JSON, or breaks the schema in any other way. An invalid optional follow-up is still dropped without rejecting the rest, as today;
- at least one nonblank quote was given and none match, which suggests the feedback is about some other text. Count strength, criterion and retry quotes; a retry change matches only if both its quotes do. Do not count a comparison that was already cleared, or the content-accuracy quote on a behavioral question.

**Saved feedback must stay readable.** One invalid record makes the app ignore all key-mode history.

- If the candidate's restored text exceeds the field's limit (1,000 characters for criterion and retry quotes, 3,000 for strengths), treat the quote as not matching.
- If any token count is not a valid number, leave out the whole optional `usage` group.
- Check the complete record against the history schema before writing it. If it fails, keep it in page memory, leave the stored history alone and show the existing "This attempt can't be saved for a refresh." Later saves must also leave that record out. A valid record that failed only because storage was unavailable is still retried with the next save, as today.

The server and the browser key mode share this code and must behave the same.

These checks cover quotes only. They cannot prove that Gemini's other sentences are right, and a quote can still match part of a longer word, as today.

### 3. Unsent drafts survive a refresh

**What is saved.** As the visitor types, save the text in the tab's `sessionStorage`, separately for each question and follow-up. Text applied from a transcript counts; a transcript that has not been applied does not.

**Where it applies.** In key mode, and wherever practice access is `demo` (the public demo and the default local demo). Read storage only once the page knows which of these applies. **The Google sign-in profile does not change:** it never reads or writes these drafts, and its storage notes stay as they are.

**Which question opens.** Keep the open starter question's ID in the page address, for example `/practice?track=swe&question=swe-debugging`, replacing the current address without adding a history entry or reloading. Arriving on `/practice` or a track link leaves the address as it is.

- A refresh opens the question in the address. If it has a saved draft, the editor opens even when the question already has feedback.
- Links that name only a track, or nothing, open the same question as today. An unknown question ID is ignored. If the question and track disagree, the question wins.
- When Back or Forward leads to a different practice address, the address decides which question opens. Adding or removing a key keeps the open question and root drafts, as today, including ones just restored by a refresh.
- Change the address only when the root starter question changes. Opening a follow-up of the current question leaves it alone, so `/practice` stays `/practice`. Opening a saved follow-up of another starter question changes it to that question.
- Opening an archived question, or a follow-up of one, removes `question` and sets `track` to its track, so a refresh there opens that track's first question.
- The address holds only a question ID and track, never any answer text.

**When the saved copy is removed.** Remove it when the submission succeeds or the text box is emptied. This affects the stored copy only: in the open page, **Edit answer**, switching questions and removing a key still show the submitted text, as today. Do not save that text again until the visitor changes it. After a refresh, a starter question's editor is empty, as today.

- A failed or interrupted submission keeps the draft. Nothing is ever submitted automatically.
- If a key-mode attempt succeeds but cannot be saved for a refresh, keep the draft. Saving an attempt must report whether it worked, instead of only setting a notice.
- Reopening a saved answer over a different draft still asks first. If the visitor agrees, it replaces the stored draft. For a server record, it also replaces the stored submission details (below) straight away with that record's own, even when the text is the same.

**Refreshing during a server submission.** The server may finish an accepted submission after the page goes away. It already treats a repeated submission ID as the same submission, so reuse that:

- Just before sending, store the submission details the page already keeps in memory (ID, question, follow-up source, earlier attempt and exact text) beside the draft.
- After a refresh or a later visit, load both. If the text is unchanged, the feedback button sends the **same ID**. While the server still has the record, this does not start a second evaluation of a finished one, even when the record is not in the loaded history. If the server has lost the record, for example after a restart, the visitor's click starts a new evaluation. If the text has changed, it is a new submission.
- When loaded history shows that ID as completed and the text is unchanged, clear the draft from storage and from the editor, and close the editor if it opened only for that draft. This applies only to details loaded from storage. It never matches by text, and **Reopen saved answer** behaves as today.
- There is no automatic polling. If the evaluation is still running, the visitor uses **Refresh history** or the feedback button, as today.
- **After a restart or expiry**, the earlier attempt or follow-up source may be gone, so resending the old details would fail every time. Only the public build handles this today, by returning `demo-history-reset` with status 409. In the default local demo with memory storage, return the same code but keep today's status 400, which an existing isolation test expects; the page decides by the code. An ID that belongs to another visitor and one that no longer exists must get the same response. The page also handles an expired demo session (401) as the public build does. In each case it keeps the draft, clears the details, and waits for another click. The signed-in profile does not change.
- Remove the stored details on success; when loaded history shows that ID as completed, even if the text has since changed; when the text box is emptied; on a confirmed session or history reset; and when a key is added or removed. The draft text stays unless a rule above removes it. An uncertain failure, such as a lost connection or history that fails to load, keeps the details.
- Key mode never stores or uses these details, and never compares its drafts with sample history.

**Limits.** A follow-up or archived draft can be shown only while that question can still be opened. If the demo history has expired or restarted, the draft cannot be recovered, and it is never attached to a different follow-up.

**Storage problems and wording**

- Ignore stored data that is malformed or longer than the answer limit. If saving fails, typing and submitting still work, and the app tries to remove the older stored copy so that outdated text does not come back.
- In the profiles above, add one sentence to the page's storage note: "Unsent drafts for starter questions survive a refresh in this tab." It must not appear in the "Google sign-in preview" note. While the latest draft cannot be saved, show "This draft can't be saved for a refresh." instead of that sentence, keeping the rest of the note.

Draft text never goes to the server before it is submitted, and never to `localStorage`, the address or a log because of this change. A browser may copy `sessionStorage` when a tab is duplicated or restored, so this is not a privacy guarantee. The public page's advice to use made-up examples stays.

## Out of scope

- Other coaching instruction changes, rubric changes, new questions and model changes.
- Better no-key sample feedback.
- Drafts across devices, across tabs or for the signed-in profile; mock interview text, which already warns before leaving.
- A list or badge showing which questions have drafts, and recovering drafts whose question no longer exists.
- Matching quotes that differ in capitals, or stopping a quote from matching part of a longer word.
- The legacy prototype, the release pipeline, dependency updates and deployment.

## How to verify

Write the failing tests first. Automated tests use simulated provider responses and make no paid calls.

**Unit**

1. Behavioral answers of 2,900, 3,100 and 10,000 characters succeed when the simulated response copies the answer, returns `No rewrite.`, returns `null` or omits `suggestedAnswer`. Test through both the server adapter and the browser path, and for a behavioral follow-up. The stored message is always the fixed one. An unfinished response is still rejected, and so is a technical response that is over the limit or lacks the field.
2. Curly quotation marks and changed whitespace match, and the stored quote is an exact piece of the submitted answer, including after emoji. A changed word, changed case (`O(n)` and `o(n)`) and a missing space do not match.
3. Check each row of the table; the Limits line with zero and four existing entries; whitespace-only criterion and retry quotes; swapped before/after quotes; and identical text claimed as an improvement, including answers that differ only between `I’m` and `I'm`, in both directions. One bad change removes the whole comparison, and its summary and next focus appear nowhere.
4. Reject when no quote matches, including when only retry quotes were given. A behavioral content-accuracy quote neither counts nor adds the Limits line. An evaluation with no nonblank quotes is accepted, as today. Clearing the comparison on a first attempt or unchanged answer adds no Limits line, but a removed strength on the same attempt does.
5. Restored quotes at and just over each field limit. A repaired record survives a round trip through key-mode history beside an older record. Save a valid, an invalid and another valid record in turn: a fresh load returns both valid ones. One invalid token count removes the whole `usage` group.
6. The server and browser paths return the same evaluation for the same response.
7. Review each existing quote-rejection test by what evidence survives. For example, the invented strength in `practice.test.ts` is the only quote, so it must still reject; the one in `byok.test.ts` sits beside a valid quote, so only it is removed.

**Browser**

1. Type a draft on a question that is not first in its track, refresh, and see the same question and text. Repeat for a retry draft on a question with feedback, and for a follow-up draft reached again from its root question.
2. After a refresh, go Home and follow another track's link: that track's first question opens, and the earlier draft appears when its question is opened. Back and Forward follow the address. An unknown question ID is ignored. Answering a follow-up on `/practice` leaves the address alone, a saved follow-up of another question changes it, and an archived question removes `question`.
3. After a success, **Edit answer**, switching questions and removing a key still show the text; after a refresh the editor is empty.
4. Refresh during a submission, with the evaluation completed at the first history load, and completed only before **Refresh history** is pressed. In both, feedback shows and the draft is gone. New typing is not removed.
5. Refresh, then press the feedback button, when the evaluation failed, is still running, or history is empty or fails to load, and after Back and a return through a Practice link. Each request reuses the original ID, and a finished evaluation does not run again. Include an older completed attempt with identical text.
6. In the public demo and the default local demo, interrupt a retry submission before it completes, restart the server, then refresh and press the feedback button: the draft stays, the old details are cleared, and one more click succeeds. No evaluation request is sent without a click on the feedback button. Repeat with a refresh after the reset message, and by submitting from a page left open while its session expired. Extend `practice-api.spec.ts`: another visitor's ID still gets 400, now with the reset code, and no attempt is created.
7. With two failed attempts of identical text and different earlier attempts, reopen one, refresh and submit: the reopened one is resumed. After an attempt is seen as completed, typing the same text again is not wiped by the next history load.
8. In key mode: a draft survives a refresh that forgets the key; matching sample history does not clear it; a follow-up draft returns when the key is added again; and a draft is kept when its attempt cannot be saved. Key mode still sends no practice requests to the app server.
9. Emptying the box, malformed data, storage that is blocked from the start, storage that fails after an earlier save, and replacing a draft with a reopened answer behave as described. An applied transcript is saved; an unapplied one is not.
10. The signed-in profile, with memory storage and with Firestore, never reads or writes the draft slot, and its notes do not change. No page shows a hydration error.
11. Rendered feedback after a repair: a quote with a line break and repeated spaces keeps them on screen; no empty "What to build on" heading, the Limits line, the fallback retry cue, and each of the three missing-comparison messages (same answers, different answers, earlier answer not loaded).
12. Update the comments in `practice.spec.ts` and `post-retry-next-question.spec.ts` that say a refresh clears drafts. Keep the assertion that the editor is empty after a successful submission and a refresh.

**Whole suite:** lint, TypeScript, unit, integration, browser and the CI public-demo image checks pass.

**Live check, only with separate owner approval:** before release, make at most four Gemini requests with made-up text: behavioral answers of about 300, 3,500 and 9,000 characters, and one technical answer. Confirm that each returns feedback and that the behavioral advice still asks for missing facts instead of inventing them. Recheck prices first. This shows that the request works, not that the coaching is good.

## Documents to update with the change

- `retry-comparison.md`: tolerant matching, restored candidate text, removing the comparison instead of rejecting the evaluation, and the new missing-comparison message.
- `bring-your-own-key.md`: draft storage, and what happens to a quote that does not match.
- `implementation-status.md`: only after release.
