# Local PDF Editor

**A free PDF editor for Mac that works entirely on your own computer.** Your files are never uploaded anywhere, and the app doesn't need the internet.

## [⬇️ Download for Mac](https://github.com/bijan86/local-pdf-editor/releases/latest/download/Local-PDF-Editor-Mac.dmg)

You need a Mac with an Apple chip (M1 or newer). To check, click the Apple menu at the top left of your screen, then **About This Mac**. The **Chip** line should start with "Apple". It won't work on Intel Macs, and there is no Windows download yet.

![Local PDF Editor showing a sample document with a highlight, a note, a drawing and a signature](docs/screenshot.png)

## How to install

1. Click the download link above and wait for it to finish.
2. Open your **Downloads** folder and double-click **Local-PDF-Editor-Mac.dmg**.
3. In the window that opens, drag **Local PDF Editor** onto the **Applications** folder.
4. Open **Local PDF Editor** from your Applications folder.

### If your Mac says it can't open the app

You will probably see this warning the first time you open the app:

<img src="docs/security-warning.png" width="280" alt="Mac warning that says Local PDF Editor was not opened because Apple could not verify it is free of malware, with the buttons Move to Trash and Done">

**This is expected.** Macs show it for any downloaded app that Apple hasn't checked. This app is free and doesn't have a paid Apple signature, so you need to allow it yourself:

1. Click **Done**. Don't click the blue **Move to Trash** button, because that deletes the app.
2. Open the Apple menu at the top left of your screen, choose **System Settings**, then click **Privacy & Security** in the sidebar.
3. Scroll down to **Security**. Next to the message about Local PDF Editor, click **Open Anyway**.
4. If the warning appears again, click **Open Anyway**, then enter your Mac password or use Touch ID.

The app then opens normally. You may need to do this again after you install an update.

**Don't see "Open Anyway"?** Try to open the app again, click **Done**, and go straight back to **Privacy & Security**. The button is only there for about an hour after you try to open the app.

Only do this for a copy you downloaded from this page. On a work Mac, your company may block apps like this one.

## How to update

1. In the app, open the **Local PDF Editor** menu at the top left of your screen and choose **Get the Latest Version…** (added in version 1.2.0). It tells you which version you have and opens the download page in your web browser.
2. If the page shows a newer version, download **Local-PDF-Editor-Mac.dmg**.
3. Quit the app, open the file you downloaded, drag **Local PDF Editor** onto **Applications** and choose **Replace**.

Your Mac may ask you to confirm with **Open Anyway** again. Your saved signature is kept. The app never goes online, so it can't tell you when there's a new version.

## What you can do with it

- **Organize pages:** reorder, rotate, delete, split and combine PDFs, or add pages from pictures.
- **Mark up:** add text, highlights, drawings, boxes and images.
- **Fill in forms**, and **sign** by drawing your signature, typing your name, or using a picture.
- **Add the date:** click where it goes to put in today’s date, then change it if you need another.
- **Redact:** permanently remove private information. It deletes what's underneath instead of just covering it.
- **Make scans searchable:** turn scanned pages into text you can search and copy (English only).

## Good to know

- Keep a copy of your original before you edit or redact an important file, and check the result before you send it.
- Signatures are pictures, not certificate-based digital signatures.
- If you insert pages from another PDF, that file's form fields and comments become a fixed part of the page.
- The app comes as is, with no warranty.

## Questions or suggestions?

[**Suggest something or report a problem**](https://github.com/bijan86/local-pdf-editor/issues/new/choose). You need a free GitHub account. Posts are public, so please don't include private documents or personal information.

---

## For developers

You need Node.js 22 or later.

    npm ci
    npm start            # run it
    npm test             # engine tests
    npm run e2e          # drives the real app (needs Playwright)
    npm run dist:mac     # .dmg, on a Mac
    npm run dist:win     # installer and portable .exe, on Windows
    npm run dist:portable  # portable .exe only, also works on Linux

### License

AGPL-3.0-or-later, because the app uses [MuPDF](https://mupdf.com). You can use it for free. If you share the app or a changed version of it, you must also share its source code under the same license, or buy a MuPDF license from Artifex.
