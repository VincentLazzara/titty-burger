import AppKit
import SaverCore
import SwiftUI

/// An image file from the blob cache, decoded off the main thread.
struct FileImage: View {
    let url: URL
    @State private var image: NSImage?

    var body: some View {
        Group {
            if let image {
                Image(nsImage: image)
                    .resizable()
                    .aspectRatio(contentMode: .fit)
            } else {
                Color.clear
            }
        }
        .task(id: url) {
            let url = url
            let data = await Task.detached(priority: .userInitiated) { try? Data(contentsOf: url) }.value
            image = data.flatMap(NSImage.init(data:))
        }
    }
}
