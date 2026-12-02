import SaverCore
import SwiftUI

/// TEST-24: the session expired; local work stays and syncs after sign-in to the same account.
struct SessionExpiredBanner: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "person.crop.circle.badge.exclamationmark")
            VStack(alignment: .leading, spacing: 2) {
                Text("Your session expired.")
                    .bold()
                Text("Your work stays on this Mac. Sign in again to sync it.")
            }
            Spacer()
            Button("Sign In") { model.signInPresented = true }
                .accessibilityIdentifier("banner.signIn")
        }
        .padding(12)
        .background(.yellow.opacity(0.25))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("banner.sessionExpired")
    }
}

/// Current account, other accounts on this Mac, add account, sign out.
struct AccountMenu: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Menu {
            ForEach(model.accounts, id: \.userID) { account in
                Button {
                    Task { await model.requestSwitch(to: account) }
                } label: {
                    if account.userID == model.currentAccount?.userID {
                        Label(name(account), systemImage: "checkmark")
                    } else {
                        Text(name(account))
                    }
                }
            }
            Divider()
            Button("Add Account…") { model.signInPresented = true }
            Button("Sign Out") { model.signOutPresented = true }
                .accessibilityIdentifier("account.signOut")
        } label: {
            Label(model.currentAccount.map(name) ?? String(localized: "Account"), systemImage: "person.crop.circle")
        }
        .accessibilityIdentifier("account.menu")
    }

    private func name(_ account: LocalAccount) -> String {
        account.email ?? account.displayName ?? account.userID.string
    }
}
