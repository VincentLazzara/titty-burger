# ADR-0003 — Native Swift clients

Status: Proposed (engineering default)

## Context
The Mac app needs a menu-bar presence, global shortcuts, ScreenCaptureKit region capture, multi-item pasteboard and drag-out, Quick Look and APNs. The iPhone app needs a share extension that saves within a tight memory limit, background uploads and offline pins.

## Decision
SwiftUI apps for macOS 14+ and iOS 17+ in one Xcode workspace, sharing the `SaverCore` package (models, GRDB store with FTS5, sync engine, Supabase client, BlobStore, status derivation, adapter host, notification scheduler). The sync engine avoids UIKit and AppKit. Mac distribution through Developer ID, hardened runtime, not sandboxed in v1.

## Consequences
- Two native UIs; shared logic in one package.
- The extension's TypeScript sync engine duplicates the Swift one; shared fixtures keep them aligned.

## Alternatives considered
- Electron or Tauri: no iOS share extension; weaker global capture and pasteboard integration.
- React Native or Flutter: the share extension, ScreenCaptureKit and background uploads would still be native code.
- Mac Catalyst: weaker menu-bar and pasteboard behavior.
