import S3Core
import UIKit
import UniformTypeIdentifiers

/// The share extension. It copies the shared file into the App Group, commits the rows, starts a
/// background upload and shows "Saved". With the "Kill extension after Saved" switch on, it then kills itself.
final class ShareViewController: UIViewController {
    private let label = UILabel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        label.text = "Saving"
        label.numberOfLines = 0
        label.textAlignment = .center
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        NSLayoutConstraint.activate([
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.centerYAnchor.constraint(equalTo: view.centerYAnchor),
            label.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 24),
            label.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -24),
        ])
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        process()
    }

    private func show(_ text: String) {
        DispatchQueue.main.async { self.label.text = text }
    }

    private func process() {
        let probe = MemoryProbe()
        probe.start()
        probe.mark("extension-start")
        let providers = (extensionContext?.inputItems as? [NSExtensionItem])?.flatMap { $0.attachments ?? [] } ?? []
        guard let provider = providers.first else { return finish("Nothing to save", ok: false) }
        let identifier = provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .image) == true }
            ?? provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .movie) == true }
            ?? provider.registeredTypeIdentifiers.first { UTType($0)?.conforms(to: .data) == true }
            ?? UTType.data.identifier

        provider.loadFileRepresentation(forTypeIdentifier: identifier) { url, error in
            guard let url else {
                ResultLog.write("ingest-failed", ["error": "\(String(describing: error))"])
                return self.finish("Could not read the file", ok: false)
            }
            probe.mark("file-representation-loaded")
            do {
                let store = try SpikeStore(groupURL: S3Config.groupURL, accountID: S3Config.accountID)
                probe.mark("store-open")
                let result = try Ingest.run(source: url, typeIdentifier: identifier, title: url.lastPathComponent, store: store, probe: probe)
                self.show("Saved")
                let asset = try store.asset(id: result.assetID)!
                let session = Uploader.session(delegate: nil)
                Uploader.start(asset: asset, session: session)
                probe.mark("upload-started")
                let summary = probe.stop()
                ResultLog.write("ingest", [
                    "type": identifier, "kind": result.kind, "bytes": result.bytes, "sha256": result.sha256,
                    "asset": result.assetID, "width": result.width ?? 0, "height": result.height ?? 0,
                    "copy_ms": result.copyMs, "thumb_ms": result.thumbMs, "commit_ms": result.commitMs,
                    "peak_footprint_mb": summary.peakFootprintMB, "start_footprint_mb": summary.startFootprintMB,
                    "min_available_mb": summary.minAvailableMB ?? 0, "estimated_limit_mb": summary.estimatedLimitMB ?? 0,
                    "marks": summary.marks.map { "\($0.stage)=\($0.footprintMB)MB@\($0.tMs)ms" },
                ])
                if S3Config.killAfterSaved {
                    ResultLog.write("extension-killed", ["asset": result.assetID])
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { kill(getpid(), SIGKILL) }
                } else {
                    self.finish("Saved", ok: true, delay: 1.5)
                }
            } catch {
                ResultLog.write("ingest-failed", ["error": "\(error)", "peak_footprint_mb": probe.stop().peakFootprintMB])
                self.finish("Save failed: \(error)", ok: false)
            }
        }
    }

    private func finish(_ text: String, ok: Bool, delay: TimeInterval = 0) {
        show(text)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
            if ok { self.extensionContext?.completeRequest(returningItems: nil) }
            else { self.extensionContext?.cancelRequest(withError: NSError(domain: "S3", code: 1)) }
        }
    }
}
