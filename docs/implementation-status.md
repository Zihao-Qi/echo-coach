# Implementation and release status

**Released 2026-12-03 UTC.** The [public practice page](https://echo-coach-demo-189032457820.us-central1.run.app/practice) serves revision `echo-coach-demo-00004-f6s`. Earlier design and deployment documents describe their own checkpoints.

| Status | What is available |
| --- | --- |
| **Public demo, no key** | Nine starter questions, hints, sample feedback, retry comparisons, one-level follow-ups, typed mock interviews, prerecorded audio, and a session recap. On starter questions, supported browsers offer dictation; the fallback recorder produces labeled sample text. Typing needs no microphone. Sample history is temporary. |
| **Public demo, with your Gemini key** | Gemini feedback and follow-ups, transcription, and on-demand audio for suggested technical answers. Requests go from the browser directly to Google. Key-mode history stays in the tab; the public app has no server-side Gemini credential or user secret configured. |
| **Retained for local or private use** | Default mock development profile; optional Auth.js, Firestore, and server-side Gemini configuration for authenticated practice. The original prototype is separate at `/legacy`; its real-mode endpoints remain blocked in production. |

## Delivery milestones

- [Typed practice and mock interview (PR #11)](https://github.com/Zihao-Qi/echo-coach/pull/11), [visual refresh (PR #12)](https://github.com/Zihao-Qi/echo-coach/pull/12), and [voice and recap (PR #13)](https://github.com/Zihao-Qi/echo-coach/pull/13) are on the live public demo. See the [deployment record](public-demo-update.md).
- [Security headers (PR #15)](https://github.com/Zihao-Qi/echo-coach/pull/15) add a nonce-based Content Security Policy and a microphone permission policy to the public build.
- [No-key browser speech (PR #16)](https://github.com/Zihao-Qi/echo-coach/pull/16) adds live words and an editable transcript in supported browsers. Unsupported browsers keep the sample recorder. Some browsers use a remote speech service; Echo Coach's server does not get the recording.
- [Browser-only Gemini key mode (PR #17)](https://github.com/Zihao-Qi/echo-coach/pull/17) adds real feedback, technical suggested-answer audio, transcription, and one-level follow-ups. Requests go directly from the browser to Google, with no app-server key or audio upload. Key-mode attempts are stored separately in the tab; remembering the key in this browser is opt-in. Follow-up answers remain typed-only on the public profile.
- [Gemini transcription compatibility (PR #18)](https://github.com/Zihao-Qi/echo-coach/pull/18) uses the provider-supported `LOW` setting. No automatic paid retries are introduced.

## Release verification

- **Build:** [Release commit `eac7f8c`](https://github.com/Zihao-Qi/echo-coach/commit/eac7f8c614bfe89650c3bc577f5a730140f38944) passed [CI](https://github.com/Zihao-Qi/echo-coach/actions/runs/46048324293). The CI image itself was not deployed. A rebuild from pinned inputs passed the release checks, including a server egress check. The exact image tested in private preview was promoted by digest without another rebuild.
- **Private preview:** Chrome captured speech from a physical microphone without a key; the editable transcript could be applied to the draft. With a real key, Gemini returned feedback, played a suggested technical answer, and transcribed synthetic speech. These requests went to Google, not Echo Coach. A blocked request kept the draft without substituting sample feedback. Mobile feedback and recap fit at 390 px.
- **Public URL:** Fresh no-key sessions loaded home, practice, and mock interview. Sample feedback worked; a separate session could not read the first session’s attempt. All 15 audio clips passed range and cache checks. Security headers, blocked routes, and rejection of cross-origin submissions passed. **Real-key calls were not repeated on the public origin.** These checks verify functionality, not transcript accuracy across speakers or the effect of feedback on interview performance.

## Reference documents

- [Browser speech and Gemini key mode design](bring-your-own-key.md)
- [Original public-demo readiness and limits](public-demo-readiness.md) and [November voice and recap deployment record](public-demo-update.md)
- [Voice and recap design](voice-and-recap.md), [retry comparison](retry-comparison.md), and [mock interview](mock-interview.md)
- [Private practice cloud configuration](cloud-setup.md) and [legacy isolation](legacy-isolation.md)
