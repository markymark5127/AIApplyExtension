# AI Apply — Chrome extension

Upload your resume once, then let AI Apply fill out job applications for you:

- **Autofill**: name, email, phone, address, LinkedIn, GitHub, portfolio, current company/title, school, etc.
- **Answers application questions**: free-text, dropdowns, radio buttons, checkboxes, and custom comboboxes. It uses your resume, the job posting, and your saved screening answers (work authorization, sponsorship, salary, EEO choices…).
- **Tailored resume upload**: rewrites your resume for each job, rendered to a clean PDF, and attaches it to the resume field. It reorders and rephrases what's already there and never invents experience.
- **Cover letters**: writes a cover letter for the job from your resume. It gets attached as a PDF, pasted into a cover-letter text box, or generated from the popup so you can copy it or download it.
- **Never submits**: filled fields are outlined green and required fields it couldn't answer are outlined orange, so you can review before you click Submit.
- **Application history**: logs each application you fill. You can export it to CSV for your job tracker.

Works on plain HTML forms and React/Vue-controlled forms (Greenhouse, Lever, Ashby, Workday, SmartRecruiters, iCIMS, Jobvite, BambooHR, Workable…), including application forms embedded in iframes.

## Install (developer mode)

1. Clone this repo: `git clone https://github.com/markymark5127/AIApplyExtension`
2. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked**.
3. Select the repo folder. The settings page opens automatically.

## Set up

1. **Resume**: drop in a PDF, DOCX, or TXT resume. It's parsed locally (pdf.js / mammoth.js), and the AI then structures it into your profile.
2. **Profile**: check the extracted fields and fix anything wrong.
3. **Screening answers**: fill in work authorization, sponsorship, salary, start date, and EEO preferences.
4. **AI provider**: choose one of these:
   - **Anthropic (Claude)**: paste an API key from console.anthropic.com. The default model is `claude-sonnet-5-5`.
   - **OpenAI**: paste an API key. The default model is `gpt-4.1-mini`.
   - **OpenAI-compatible**: any `/v1/chat/completions` server, such as [Ollama](https://github.com/ollama/ollama) (`http://localhost:11434/v1`, free and local), LM Studio, OpenRouter, or Groq.

   Click **Test connection** to check it works.

## Use

On any job application page, do one of the following:
- Click the floating **✦ AI Apply** button (bottom-right), or
- Press **Alt+Shift+F**, or
- Right-click and choose **AI Apply: fill this application**, or
- Open the toolbar popup and click **Fill this application**.

The popup can also **write a cover letter** for the current job (copy it or download a PDF) and **download a tailored resume** without filling anything.

For multi-page applications like Workday, click AI Apply again on each step. The tailored resume and cover letter are cached per job, so they aren't regenerated.

## How it works

```
manifest.json                MV3 manifest
src/background/background.js Service worker: storage, caching, orchestration across frames, history
src/background/ai.js         Anthropic / OpenAI / OpenAI-compatible client + prompts
src/content/fields.js        Field discovery, label detection, standard-field matching, React-safe value setting
src/content/content.js       Job posting extraction (JSON-LD JobPosting + DOM), fill pipeline, floating button, toasts
src/shared/pdf.js            Resume + cover letter PDF rendering (jsPDF)
src/options/                 Settings page: resume upload/parsing, profile editor, screening answers, history
src/popup/                   Toolbar popup
lib/                         Vendored open-source libraries (see below)
test/                        Puppeteer end-to-end test with a mock AI server
```

The fill pipeline runs in this order:
1. Read the job posting from schema.org `JobPosting` JSON-LD when the page has it, or from the DOM otherwise.
2. Attach documents first, because many ATSs parse the resume and prefill fields themselves.
3. Fill the standard fields from your profile with no AI call.
4. Send all remaining questions, with their options, to the AI in one batched request, then apply the answers.

## Privacy

Your resume, profile, and API key are stored in `chrome.storage.local` in your browser. They are only sent to the AI provider you configure, and only when you trigger a fill, a cover letter, or a tailored resume. There is no backend server.

## Open-source libraries used

| Library | Purpose | License |
|---|---|---|
| [mozilla/pdf.js](https://github.com/mozilla/pdf.js) (pdfjs-dist 4.10) | Extract text from PDF resumes | Apache-2.0 |
| [mwilliamson/mammoth.js](https://github.com/mwilliamson/mammoth.js) 1.13 | Extract text from DOCX resumes | BSD-2-Clause |
| [parallax/jsPDF](https://github.com/parallax/jsPDF) 4.2 | Generate tailored resume and cover letter PDFs | MIT |
| [puppeteer/puppeteer](https://github.com/puppeteer/puppeteer) (dev only) | End-to-end tests | Apache-2.0 |

Each library's license is included in its `lib/` folder.

## Development

```bash
npm install          # installs puppeteer-core for tests
npm test             # loads the extension in Chrome and fills test/fixtures/application.html with a mock AI
npm run zip          # packages the extension for the Chrome Web Store
```

Set `CHROME_PATH` if Chrome isn't in a standard location. Test artifacts (the generated PDFs and screenshots) are written to `test/output/`.

## Limitations

- Always review before submitting. AI answers can be wrong, and some custom widgets (date pickers, unusual dropdowns) may need a manual touch.
- Scanned (image-only) PDF resumes can't be parsed. Upload a text PDF or DOCX instead.
- Sites that block automated input, or that require logging in or CAPTCHAs, still need you to do those steps yourself.

## License

MIT
