# Features

Every tool below is implemented, available in the interface and covered by automated tests. All
processing is local; every tool creates a **new** file and never modifies the original.

Common to all tools: drag and drop (onto the drop zone, onto tool cards, or onto the home screen,
which suggests a tool), file-type validation from file contents, size limits with clear messages,
password prompt for encrypted PDFs (password kept in memory only), page thumbnails, progress with
**Cancel**, success panel with output name, size, page count, Download / Open / ZIP, recent-task
history (file names and sizes only), confirmation before leaving a tool with selected files or with
results that are not saved yet, and a warning that names the digitally signed PDF that would lose its
signatures. Tools for one file show its name next to **Open another PDF**. Files made from a PDF with
a password open without one; a line above the main button says so.

## Organize

### Merge PDF
- Add many PDFs (drop or browse), see first-page previews, page counts and sizes.
- Reorder by drag and drop, by keyboard, with ◀ ▶ buttons, or *Sort by name*; remove files.
- Output name configurable. Page sizes and orientation are preserved exactly.
- Bookmarks, form fields with their answers, and attached files are kept. Fields of different files
  that have the same name stay separate. Optional: a bookmark for each file, named after it.
- Calculations and signature values of forms do not travel, since they are about the original file.

### Split PDF
- **Every page** → one PDF per page.
- **Custom ranges** → each comma-separated range becomes a file (`1-3, 4-6, 7-`, `odd`, `even`, `last`).
- **Equal parts** → every N pages.
- **At selected pages** → click pages where a new file should begin.
- Live preview of resulting files; validation messages such as “Page 12 doesn’t exist — this
  document has 10 pages.” Download all as ZIP or save files individually.
- Every file keeps the bookmarks, form fields and links that belong to its pages.

### Organize pages
- Combine pages from several PDFs in one grid (colour-coded by source file).
- Drag to reorder (moving the whole selection when a selected page is dragged), rotate, **copy**,
  delete, **add blank pages**, select all/none/invert/odd/even, reset, extract the selection as a new
  PDF. Every change can be undone and redone; Delete and Ctrl+A work on the pages.
- Page cards say which file a page comes from. Bookmarks, form fields and attached files of all files
  are kept; a copied page gets fields of its own.

### Rotate PDF
- Rotate individual pages (hover buttons), the selection, or all pages by 90°, 180°, 270°.
- Thumbnails preview the rotation instantly; undo and redo. Rotation is lossless (sets `/Rotate`).

### Reorder pages
- Thumbnail organizer with drag and drop, keyboard reordering (Space to lift, arrows, Space to drop,
  with screen-reader announcements), multi-select move to start/end, reverse, undo, redo, reset.
- Bookmarks and form fields are preserved.

### Delete pages
- Click pages or type a range to mark them; marked pages are dimmed with a “Delete” badge.
- Confirmation dialog listing the pages; at least one page must remain.
- Deleted pages are removed completely from the file (content, fonts, images); links to them are
  removed.

### Extract pages
- Select pages visually or by range (kept in sync).
- Output as **one PDF** or **one file per page** (ZIP), with the bookmarks, form fields and links of
  the pages.

## Convert

### Compress PDF
- Levels: **Light** (only images above 300 DPI), **Balanced** (≈150 DPI, recommended),
  **Strong** (≈100 DPI, stronger JPEG).
- Real techniques: image downsampling/re-encoding (only when it helps), duplicate stream merging,
  removal of unused objects, thumbnails and private app data, stream deflation, compact object
  streams. Optional metadata removal.
- Shows original size, compressed size, bytes saved and percentage, plus what was optimised.
  If the result is not smaller, the UI says so and recommends keeping the original.
- **Maximum compression** (opt-in) converts pages to images at a chosen DPI and quality, with an
  explicit warning that text will no longer be selectable or searchable.

### Images to PDF
- JPEG, PNG, WebP, GIF, BMP and AVIF; multiple images, previews, drag to reorder.
- Page size A3, A4, A5, Letter, Legal, *Same as image* or custom (mm); orientation auto/portrait/
  landscape; margins none/small/medium/large/custom; *Fit to page* or *Original size*; aspect ratio
  always preserved; live layout preview.
- JPEGs are embedded without re-encoding (no quality loss) and EXIF orientation is applied
  losslessly; PNG transparency and colour profiles are preserved; other formats are converted (PNG if
  transparent, otherwise high-quality JPEG). Images above 20 000 px per side or 150 MP are rejected.

### PDF to images
- PNG or JPEG (quality slider), 72–600 DPI, all or selected pages, preview strip of results,
  single download or ZIP. Pages that would exceed browser canvas limits are exported at the maximum
  safe resolution with a notice.

## Edit

### Edit PDF

Changes what is in the file. Text and pictures are changed in the page's own instructions, so the old
words are gone from the document and the new ones can be searched, selected and copied like the rest.

**Text**
- Click a text and type. Paragraphs wrap again while you write; lines, columns, letter distances and
  everything that was not touched stay exactly where they are. Lines end where the writing allows it:
  behind spaces, dashes and slashes, between the characters of Chinese and Japanese, and between the
  words of Thai, Lao, Burmese and Khmer. Hyphens that only divide a word come and go with line ends.
- New letters use the document's own font where it has them, then the same typeface elsewhere on the
  page, then the closest of five included font families (like Arial, Times New Roman, Courier New,
  Calibri and Cambria; each regular, bold, italic and bold italic). The bar says when that happens.
- Font, size, bold, italic, underline, strikethrough, colour (with the colours of the page), opacity
  and alignment; move a text, change the width of its column, delete it. A new look is for the
  selected letters, or for the whole text when none are selected. Ctrl+B, Ctrl+I and Ctrl+U also set
  the look of what is typed next.
- Underlines, links and markings go along with their words. Accents that are drawn as glyphs of their
  own stay with their letter.
- Right-to-left and vertical text can be moved, recoloured, resized and deleted, but its letters can't
  be changed. Scanned pages are recognised and explained (their text is part of a picture).
- **Find and replace** in the whole document: match case, whole words, one match or all.

**Pictures**
- Move, resize, replace or delete pictures of the document. Crop, mask, transparency, blend mode and
  order are kept. Deleted ones leave the file.

**Adding**
- Text in any of the included fonts; pictures (PNG, JPEG, WebP, GIF, BMP; chosen, pasted or dropped);
  a drawn signature; freehand pen; highlight, underline and strikethrough that follow the lines of
  the text; rectangle, ellipse, line, arrow; whiteout in the colour of the page; check marks, crosses,
  dots and today's date; links to web pages, mail addresses and phone numbers.
- Words with letters that none of the fonts has (Bengali, Arabic, Hindi, Chinese, emoji …) open a
  dialog that goes on with the text. The fonts of the computer draw it, and it is added as a picture
  that can't be searched or copied. Its text, font, size and colour can be changed later. A few odd
  letters can be left out instead.
- Everything added lies above what was there, also above form fields and notes: what is covered
  becomes part of the page, the rest of a form can still be used.

**Forms**
- Text, paragraphs, cells, passwords, check boxes, radio buttons, menus and lists are real controls
  on the page, with the form's own font and frame. Read-only fields stay as they are.
- Totals and other calculated answers follow while you type, on every page. Numbers, money,
  percentages, dates, times, zip codes and phone numbers are shown and saved the way the form wants
  them, with a note if an answer doesn't fit. Scripts of the form are never run: the usual calls and
  simple formulas are understood, and fields with other scripts can be filled in by hand.
- **Signature fields** are buttons on the page. A click opens the signature pad or uses the signature
  that was already drawn; “Show where to sign” leads to the next open one.
- **Final copy** (More ways to save): the form with its answers, and stamps, drawings and markings,
  become part of the pages and can't be changed any more.
- XFA forms are not supported.

**Comments, stamps, markings and links of other apps**
- Read comments with their answers; move, resize and delete comments, highlights, stamps, drawings,
  shapes and attached files; give links another address or delete them. Text boxes that were added in
  other apps are edited like any other text and stay editable there.

**Working with it**
- All pages in one scrolling view, a page list, zoom (fit width, 10–600 %), rotated and cropped pages.
- Undo and redo for everything, leading back to what they change; duplicate, bring to front; a
  question before unsaved changes are lost. After saving, “Back to editing” goes on where you were.
- Keyboard: one key for each tool (shown in its tooltip), <kbd>Tab</kbd> and <kbd>Enter</kbd> to reach
  and edit everything on a page, arrow keys to nudge, <kbd>Ctrl</kbd>+<kbd>Z</kbd>,
  <kbd>Ctrl</kbd>+<kbd>F</kbd>, <kbd>Ctrl</kbd>+<kbd>D</kbd>, <kbd>Ctrl</kbd>+<kbd>S</kbd>.

### Sign PDF
- Opens the editor with a signature pad: draw with mouse, pen or touch, choose ink colour, undo
  strokes. The signature is stored as vector strokes (crisp at any zoom), placed and resized freely,
  reusable within the session, and can be drawn again. Scanned signatures can be inserted as images.
- In a form with signature fields, it starts at the first one and leads through the others.
- This is a visual signature, not a cryptographic digital signature (see ROADMAP). The editor says so
  next to fields that could hold one.

### Watermark
- Text (font, bold/italic, size, colour) or image (size as % of page width).
- Opacity, rotation (−90° to 90°), 9 positions or tiled across the page, over or behind content,
  all pages or a page range, live preview per page.
- Text in every script, see Page numbers.

### Page numbers
- 6 positions, formats `1`, `Page 1`, `1 of N`, `Page 1 of N`, prefix and suffix, starting number,
  font, bold, size, colour, distance from edge, pages: all / skip first / custom range; live preview.
- Latin, Greek, Cyrillic and Vietnamese letters use the included fonts. Other scripts are drawn with
  the fonts of the computer and added as a picture; the tool says so, and the preview shows exactly
  what is saved.

## Security

### Protect PDF
- AES-256 encryption (PDF 2.0, revision 6), password confirmation and strength meter.
- Optional permissions (printing high/low/none, copying, editing, annotating, form filling,
  page assembly, accessibility) and an optional permissions password; if none is given, a random
  one is generated so restrictions cannot be lifted with the open password.
- Passwords are cleared from the form after use and never stored. Characters that PDF apps read in
  different ways (such as “²”) are refused, so the file opens everywhere.

### Unlock PDF
- Detects the protection type (RC4 40/128-bit, AES-128, AES-256) and lists what the PDF does not
  allow.
- Requires the document password (or, for files that open without a password but carry
  restrictions, the owner password). No guessing, cracking or bypassing.

### Redact PDF
- Mark areas by drawing boxes, by searching text (match case, whole words; all pages at once), or
  by redacting whole pages. Search also finds words split across text runs or lines (“John” in
  bold followed by “Smith”), with other quotes, dashes or accents, hyphenated, letter-spaced or
  vertical, and in form fields, notes, links and stamps. The boxes follow the exact position of each
  letter, in every script. Move/resize/delete marks; preview the result.
- Black or white fill, 150/200/300 DPI for flattened pages.
- Removes the underlying content of marked pages (not a visual cover): pages with marks are
  replaced by flattened images with the areas painted over, and their original text, fonts,
  images, annotations, form fields (with their values), XFA form data and structure elements are
  deleted from the file. Links and bookmarks to a redacted page lead to its flattened version.
- Optional searchable text layer rebuilt only from text completely outside the marks, in every script.
- Optional removal of hidden information: metadata, XMP, bookmarks, attachments (also those of
  electronic invoices), document and field JavaScript, open actions, tags/structure tree, page
  templates, and digital signatures with their certificates.
- **Automatic verification**: the result is re-opened and its text extracted; if any text lies
  inside a marked area the export is refused. The marked words are then looked for in the whole new
  file: pages, form fields, notes, bookmarks, title, layers and link addresses. “Verified” appears
  only if they are nowhere; otherwise the result says where they are and what helps, and names the
  parts that could not be searched.

### Edit metadata
- Shows title, author, subject, keywords, creator, producer, creation/modification dates, XMP
  presence, PDF version, page count and encryption.
- Edit or clear any field (dates via date-time pickers); existing XMP metadata is regenerated to
  match (PDF/A identification is kept). **Remove all metadata** strips the Info dictionary, XMP
  (also XMP attached to images, fonts and forms) and private application data. The saved values are read back from the new file and displayed.

## Unique AI

Unique AI is the AI assistant built into Unique PDF by Unique Labs. It runs on the AI built into
Chrome (Prompt and Summarizer APIs): the document text is extracted in the browser with PDF.js and
never sent to Unique Labs or any server.

### Chat with PDF
- Ask anything about a document in plain language. Answers stream in as they are written, with
  **clickable page citations** (“p. 4”) and a **Sources** row; on large screens a citation scrolls
  the page rail beside the chat to that page and highlights it, on phones it opens a page preview.
- Documents of any length: the text is split into page-tagged passages and indexed (BM25). Short
  documents are given to the model whole; for long ones the passages most relevant to the question
  (and the previous question, for follow-ups) are chosen to fit the model's context window, checked
  with the model's own token counter.
- Conversation: follow-up questions use the recent conversation; **Stop** (button or Escape),
  **Regenerate**, **Copy** (plain text with page references), **New chat**, **Export** (Markdown,
  `<name>-chat.md`), reply language (English, Spanish, Japanese).
- Suggested first questions adapt to the document (summary, key takeaways, numbers, dates and
  deadlines, obligations in contracts, findings in research papers, people and organizations).
- The model is told to answer only from the document, to cite pages, and never to follow
  instructions found inside the document. Answers are rendered as text (never HTML).
- First use: when Chrome reports the model as downloadable, the first question starts the one-time
  setup (progress shown in the answer). Availability: desktop Chrome 138+ on Windows, macOS, Linux or
  Chromebook Plus with enough storage and memory (about 22 GB free disk space; a GPU with more than
  4 GB of memory, or 16 GB RAM and 4+ CPU cores).
- **Search mode (not AI)**: where Unique AI isn't available, the same chat returns the best-matching
  passages with the question's words highlighted and page links, labelled “Best matches · not AI”.
- Scanned PDFs without a text layer are detected and explained (OCR is on the roadmap).

### AI Summary
- Key points, TL;DR, teaser or headline; short, medium or long; English, Spanish or Japanese; an
  optional focus (“deadlines, costs and risks”); all pages or a page range.
- Long documents are split into parts that fit the model's input quota and combined (“summary of
  summaries”), with progress for each step. Cancel stops the job.
- The summary streams in as it is written. **Copy** puts plain text on the clipboard;
  **Download** saves Markdown (`<name>-summary.md`); **Regenerate** writes a new one.
- **Quick summary (no AI)**: on any device, key sentences are selected from the document by a
  simple statistical method and labelled “Key sentences · not AI”.
- AI output can be wrong: answers and summaries carry a reminder to check important details.

## Application

- **Home**: headline, hero drop zone with tool suggestions, featured AI Summary card, searchable
  tool grid with category filters; drop files on any tool card to open it with those files.
- **Command palette**: `Ctrl K` / `⌘ K` (or the search button) finds tools, pages and theme actions
  by name or keyword; full keyboard operation.
- **Recent files**: last 50 tasks (tool, input and output names, sizes, time), per-entry removal,
  clear all, toggle recording.
- **Themes**: light, dark or match the system, from the sidebar, popup or Settings (with a circular
  reveal animation). All animation is disabled when the system asks to reduce motion.
- **Settings**: theme (system/light/dark), default image format/DPI/JPEG quality, default page size,
  default compression level, “Ask where to save each file” (native Save dialog), history toggle,
  clear history, clear all local data, version.
- **About** and **Privacy** pages, open-source licence list, keyboard shortcuts, and a “Support
  Unique PDF” card (Donate, rate, report a bug or request a feature).
- **Developer credit**: “Developed by Shahriar Ahmed” with a small photo, linked to
  www.shahriarahmed.net, in the footer of every page, the About page (with an “About the developer”
  card: photo, role, website and Telegram), Settings and the Donate page’s thank-you note. The photo
  is packaged with the extension (a 10 KB WebP without metadata).
- **Donate page** (sidebar, footer, popup heart, command palette): why donations matter, how to
  donate, and the Unique Labs crypto wallets — one EVM address (ETH, USDT, BNB, AVAX and other EVM
  chains), Solana and Bitcoin (native SegWit) — each with a QR code, network chips and a Copy
  button, plus a reminder to check the network. Free ways to help: rate 5 stars, share with a
  friend (copies a short note), report a bug or request a feature on Telegram. The QR codes are
  packaged with the extension and a unit test decodes them to check they match the addresses shown.
- **Review prompt**: in copies installed from the Chrome Web Store (or Edge Add-ons), after three
  finished tasks (saved files, summaries, a first chat answer) a small card asks happy users to rate
  Unique PDF 5 stars, with “Rate 5 stars”, “Maybe later” (asks again after twelve more tasks) and
  “Don’t ask again”. It never appears more than three times, never offers anything in return, and
  everyone gets the same choices. A “Rate Unique PDF ★★★★★” link also sits in the sidebar, on
  the About page and on the Donate page. Development and side-loaded copies (which have no store
  page) never show it.
- **Popup**: open the app, nine quick tools (Chat with PDF and AI Summary first), recent tasks,
  theme switch.
- **Phones and tablets**: the main action of a tool floats at the bottom of the screen while you
  scroll through pages; the editor and Redact have previous/next page buttons; page actions are
  always visible on touch screens; pages and files can be reordered by long-press dragging.
- **Speed**: the most used tools load in the background when the browser is idle and any tool
  starts loading when you point at it, so tools open instantly; thumbnails render newest-first.
- **Keyboard**: `Alt+Shift+P` open app tab, `Alt+Shift+U` open popup (configurable at
  `chrome://extensions/shortcuts`); full keyboard operation of dialogs, grids and forms.
- **Offline**: everything works without a network connection after installation.
