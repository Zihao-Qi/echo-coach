# Echo Coach

When you practice for an interview alone, it’s easy to move on after one answer. Echo Coach helps you take a second pass: pick a question, write your answer, revise one detail, and compare the two attempts.

[Try the public demo](https://echo-coach-demo-189032457820.us-central1.run.app/practice) with a fictional answer. No account, microphone, or API key is required.

## How practice works

Choose one of nine behavioral, software engineering, or AI/ML questions. Get a hint if you’re stuck, then use the retry prompt to guide your revision. For an uninterrupted run, try the three-question typed mock interview instead.

**Without a key**, type your answer or dictate it on a starter question. Your browser may send audio to its speech provider. If dictation isn’t supported, the recorder gives you labeled sample text instead of your words. If you deny microphone access, you can still type. Submitting sends your answer text to Echo Coach for **sample feedback**, not an assessment of your answer.

**With your own Gemini key**, you can get feedback on your answer, answer follow-ups, transcribe a recording, or listen to a suggested technical answer. Your browser sends the key and the content needed for that request directly to Google, not to Echo Coach. Google’s quotas and charges may apply.

## What’s been tested

The public release served all 15 audio clips and kept one practice session’s answers out of another. On the same build in private preview, Chrome dictation captured spoken words, and real Gemini requests returned feedback, audio, and a transcript. These are functional checks, not a measure of coaching quality. [Release checks and limits](docs/implementation-status.md#release-verification).

## Run locally

With Node.js 22:

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The default setup uses sample feedback and needs no key.

[Release status](docs/implementation-status.md) · [Future ideas](docs/future-ideas.md)
