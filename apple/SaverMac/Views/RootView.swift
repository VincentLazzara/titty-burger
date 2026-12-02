import SaverCore
import SwiftUI

struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        Group {
            switch model.phase {
            case .starting:
                ProgressView()
            case .failed:
                ContentUnavailableView(
                    "Saver cannot start", systemImage: "exclamationmark.triangle",
                    description: Text("The server address is missing from this build."))
            case .signedOut:
                if model.onboardingPending {
                    OnboardingView()
                } else {
                    SignInView()
                }
            case .signedIn:
                if let library = model.library {
                    LibraryWindowView(library: library)
                        // A new account gets a new view tree and selection.
                        .id(library.engine.userID)
                }
            }
        }
        .sheet(isPresented: $model.signInPresented) {
            SignInView(isSheet: true)
                .frame(width: 420)
        }
        .sheet(isPresented: $model.signOutPresented) {
            SignOutSheet(email: model.currentAccount?.email ?? "")
        }
        .alert(
            String(localized: .settings("Switch account?")),
            isPresented: Binding(get: { model.pendingSwitch != nil }, set: { if !$0 { model.pendingSwitch = nil } }),
            presenting: model.pendingSwitch
        ) { pending in
            Button(.settings("Switch")) { Task { await model.switchTo(pending.account) } }
            Button(.settings("Cancel"), role: .cancel) {}
        } message: { pending in
            Text(pending.message(from: model.currentAccount?.email))
        }
    }
}
