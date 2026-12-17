# Changelog

What changed in each release of `@sarv-in/email-chat-view`, for a host
upgrading. This file starts at 0.2.7; for an earlier release, read the commits
between its tag and the one before it (`git log v0.2.5..v0.2.6`, say).

## [Unreleased]

## [0.4.1]

### Fixed

- **A long reply chain no longer freezes the view.** A thread where every
  message quotes the whole conversation inside the one before it (56 Gmail
  messages, the newest 2.7 MB of HTML) froze a host's reader for 51 seconds
  while the bodies were split into bubbles. Two costs grew with the square of
  the body, and both are gone; the bubbles come out exactly as before:
  - The checks that judge each element of a body (is it a block of its own,
    does it hold a quote, is it empty) listed every matching element inside it
    just to learn whether there was one. They now stop at the first match.
  - Every quoted message was cut out of a full copy of the body, so a body was
    copied once per quote level, and again for each older message carrying
    the same history. `sliceBetween` now copies only what ends up in the
    slice, the way `Range.cloneContents` does.

  The iOS and Android page and `EmailChatCore` are rebuilt with the first fix.
  They clean each mail on its own and never cut a body into quoted messages,
  so the second does not reach them.

### Security

- **`dompurify` is now `^3.5.0` (3.5.1) and `postal-mime` `4.0.11`**, which
  clears every advisory `pnpm audit --prod` reported against 0.4.0. The two
  high ones: a DOMPurify `SAFE_FOR_TEMPLATES` bypass (CVE-2026-144292), and
  postal-mime spending quadratic CPU on a header of many joinable base64
  encoded words (GHSA-f2hq-32vh-53cc), which a crafted message could make
  `parseRawMail` do. The view never turns on `SAFE_FOR_TEMPLATES`, `IN_PLACE`,
  an XHTML `PARSER_MEDIA_TYPE` or a hook, so none of the DOMPurify advisories
  reached its sanitizer; the bump is for the copy a host installs, and for the
  mobile page, which bundles it. Two things a host can notice from
  postal-mime's fixes since 4.0.4:
  `parseRawMail` now rejects a message of more than 10,000 MIME parts or
  10,000 forwarded addresses, and some messages parse more correctly (an HTML
  part's `<meta charset>` is honoured, text with no usable charset is read as
  UTF-8 or Windows-1252, and comments, groups and quoted strings in an
  address list are read the way RFC 5322 defines them).

## [0.4.0]

### Added

- **Plain text bodies: `bodyFormat: 'html' | 'text'`** on `mailsToMessages`,
  `mailToMessage` and `threadToMessages`. `'html'` (rich text) is the default
  and changes nothing. `'text'` returns the same cleaned body as readable plain
  text — line breaks, list bullets and `<pre>` kept, styles and images dropped —
  for a host that draws its own bubbles, a notification or a search snippet.
  It is derived from the cleaned HTML, so quoted history and signatures stay
  gone, and it is memoized in the existing body and segment caches.
- **`htmlToPlainText(html, parser?)`**, the conversion `'text'` uses, for a
  string you already hold.
- **`parseRawMail(raw, options?)`** reads a whole raw message — an `.eml` file,
  an IMAP `BODY[]` fetch, a Gmail `format=raw` payload — from a string,
  `ArrayBuffer`, `Uint8Array` or `Blob`/`File`, and returns a `Mail` for any of
  the transforms. Headers, charsets, attachments and their sizes are mapped;
  `cid:` images are inlined as `data:` URIs unless `inlineImages: false`; a mail
  with no `Date` header is dated from its `Received` header, and one with
  neither is `NaN` (an unknown date), never 1970. A web client such as
  SarvInbox can now render a dropped `.eml` or IMAP source without its own
  MIME code. MIME decoding is done by the new `postal-mime` dependency.
- **`EmailChatCore` for iOS and Android: the transform as data, no WebView.**
  For apps that build the chat UI natively. It runs the same transform in
  JavaScriptCore (iOS) or a sandboxed V8 isolate (Android, API 26+, check
  `EmailChatCore.isSupported()`) and returns typed `ChatMessage` values in
  rich or plain text, and parses raw `.eml` bytes into `Mail`. The Android
  library's `minSdk` stays 24; the view still works there. See
  [mobile/README.md](mobile/README.md#data-only-emailchatcore).

### Changed

- **The Swift package now supports iOS 15 and macOS 12** (it required iOS 16.2
  and macOS 13.1). Safari before 16.2 has no `color-mix()`, which the view
  used for two colours: a designed mail's page now prints on the plain surface
  there instead of turning transparent over the sender's tint, and the wash
  that softens a sender's coloured table cells is written as `rgba()`, which
  every browser reads. Nothing changes on newer browsers.
- The mobile README now lists each platform minimum, the reason for it, and
  what would have to change to go lower.
- The README has a "How it works" section with diagrams of the paths from raw
  mail or stored rows to a rendered bubble.

## [0.3.0]

### Added

- **iOS and Android packages.** The chat view in native apps, inside a WebView
  that loads one bundled page built from this source: a Swift package
  (`EmailChatThread` for SwiftUI, `EmailChatWebView` for UIKit) and an Android
  library on JitPack (`EmailChatView`). Typed `Mail` in, typed events out (link
  tapped, retry, attachment, load older, visible mails). See
  [mobile/README.md](mobile/README.md).

### Changed

- One version tag now releases npm, the Swift package and the JitPack library
  together, and a tag is refused if the committed mobile page is stale.

## [0.2.7]

### Added

- **`onLoadRemoteImages(message)`** on `MailChatView`, `ChatBubble` and
  `MessageBody` (and `onFrameLoadImages()`, without the message, on
  `SandboxedBody`). It fires when the reader clicks a bubble's "Load images"
  banner, after that bubble's own images have been let through, so a host can
  remember the sender and answer `blockRemoteImages` differently for their other
  bubbles and their future mail. Until now the banner told nobody: the one
  bubble loaded, and a host with a per-sender allowlist never learned of the
  click. Remembering has to re-render the view for the other bubbles to load:
  the predicate is only asked again when `MailChatView` renders, and the view
  does not watch the host's list. The callback is read at click time, so an
  inline arrow function never rebuilds a frame. Without it the banner behaves
  exactly as before.

### Changed

- **A follow-up in a sender run now has a slim header** with its own time,
  followed by the host's `renderHeaderMeta` marks — no avatar, name or
  recipients. It used to have no header at all, and when the host rendered a
  mark (a security shield), that mark sat alone on a row above the bubble with
  no time, which read as a broken message — most visibly when someone sends the
  same message twice. The time is the same `<time>` element a full header
  renders (UTC `dateTime`, full-date tooltip, `~` for an inferred date). A
  follow-up with no readable date and no marks still renders no header.
- The follower's header class is now `.sec-head.sec-head--run` (it was
  `.sec-head.sec-head--meta-only`, and only when there were marks). A host that
  styled `.sec-head--meta-only` should move the rule to `.sec-head--run`. Its
  row is centred rather than on a baseline, so the time sits level with a
  host's icon.
- `CHANGELOG.md` now ships in the npm package.

[Unreleased]: https://github.com/Sarv/email-chat-view/compare/v0.4.1...HEAD
[0.4.1]: https://github.com/Sarv/email-chat-view/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/Sarv/email-chat-view/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/Sarv/email-chat-view/compare/v0.2.7...v0.3.0
[0.2.7]: https://github.com/Sarv/email-chat-view/compare/v0.2.6...v0.2.7
