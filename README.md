# Udemy Closed Caption Extractor (Console Script)

Extract caption files (VTT/SRT) for a Udemy course you own, directly in your browser. The script runs entirely client‑side and never sends data anywhere; it only uses your logged‑in Udemy session to read caption metadata and trigger downloads locally.

## Requirements

- You must be logged in to your Udemy account and have legitimate access to the course (purchased through Udemy or an active subscription). Trial/preview access is insufficient.
- You must run this on the course landing page (e.g., `https://www.udemy.com/course/<course-slug>/`). Do not run it on the "learn" classroom URL.
- A modern desktop browser (Chrome, Edge, or Firefox). Chrome is recommended because it handles multiple automatic downloads more smoothly.

## How to Use

1. Navigate to the course landing page of a course you own: `https://www.udemy.com/course/<course-slug>/`.
   - Important: It must be the landing page; the script listens for the `course-landing-components` API on that page.
2. Open the browser developer console:
   - macOS: Press `Cmd + Option + J` (Chrome/Edge) or `Cmd + Option + K` (Firefox).
   - Windows/Linux: Press `Ctrl + Shift + J` (Chrome/Edge) or `Ctrl + Shift + K` (Firefox).
3. Open `udemy_caption_snatcher.js` from this repository and copy its entire contents.
4. Paste the script into the console and press Enter.
5. Wait a moment. An in‑page panel titled "Udemy CC — Lectures" will appear with a table of lectures and actions:
   - "Export CSV" — downloads a CSV of the lecture list with caption API URLs.
   - "Export HTML" — downloads an HTML table of the same data.
   - "Download All Captions" — downloads all detected caption tracks.
   - "Concurrency" — adjust simultaneous downloads (1–15). Increase gradually if needed.
   - "Cancel" — cancels ongoing downloads.
6. Before using Export or Download, wait for the console to show a readiness summary like below. Until you see this, the script cannot export or download anything:

   ```
   [Udemy CC] Summary (ready): {courseId: 4344032, lecturesTotal: 752, lecturesWithCaptions: 746, lecturesMissingCaptions: 6, sampleLectureApi: 'https://www.udemy.com/api-2.0/users/me/subscribed-…rite,slides,slide_urls,download_urls,external_url'}
   ```

Downloaded files will appear in your browser’s default download directory. Filenames are sanitized from lecture titles; if multiple tracks exist per lecture, they include a track index.

### Screenshot

![Udemy subtitle extraction screenshot](result-screenshot/udemy-subtitle-extraction-screenshot.png)

## Notes and Limitations

- The script prefers English captions (`en_US`) when available; otherwise, it takes the first track provided by Udemy.
- Some lectures do not have captions; those will be reported as missing.
- Browsers may block multiple automatic downloads; if prompted, allow multiple downloads for `udemy.com`.
- If you see a message about listening for `course-landing-components`, refresh the landing page and run the script again.

## Privacy and Security

- 100% client‑side: no servers, no external requests beyond Udemy’s own APIs; no analytics or telemetry.
- Uses your current logged‑in session (`credentials: include`) only to read caption metadata and fetch the caption files for your personal use.

## Responsible Use and Legal

- This tool is for personal learning only, to assist with studying via captions. It is NOT intended for piracy or redistribution.
- Do not share, sell, republish, or otherwise distribute caption files from courses you do not have the right to share.
- Respect Udemy’s Terms of Use and the course’s licensing. You are solely responsible for how you use this tool.
- The authors are not affiliated with Udemy, and this project is provided "as is" without warranty of any kind.

## Troubleshooting

- No panel appears:
  - Ensure you are on the course landing page, not the classroom page.
  - Make sure you are logged in and own/have subscription access to the course.
  - Refresh the page and run the script again; some blockers/extensions can interfere with network capture.
- Downloads don’t start or get blocked:
  - Allow multiple automatic downloads in your browser when prompted.
  - Reduce the concurrency value and try again.
- Missing captions for some lectures:
  - Those lectures may not have captions available from Udemy.

## Project Structure

- `udemy_caption_snatcher.js` — the console script to paste on the course landing page.

---

By using this tool you confirm that you have lawful access to the course content and that you will use the downloaded captions strictly for personal study.
