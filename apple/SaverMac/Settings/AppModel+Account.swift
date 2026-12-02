import Foundation
import SaverCore

/// The result of `AppModel.deleteAccount`.
enum AccountDeletionResult: Equatable {
    /// The server accepted the request and this Mac removed the account's data.
    case deleted
    /// The typed email is not the account's email. Nothing changed.
    case emailMismatch
    /// The request failed (offline, session expired). Nothing changed.
    case failed
}

/// A switch to another account that waits for the user to accept the unsynced-work warning.
struct PendingSwitch: Identifiable, Equatable {
    let account: LocalAccount
    let work: UnsyncedWork
    var id: EntityID { account.userID }

    /// The alert text: what has not synced, and that it stays with the account it belongs to.
    func message(from email: String?) -> String {
        let stays = email.map { String(localized: .settings("This work stays with \($0). It syncs when you switch back to that account.")) }
            ?? String(localized: .settings("This work stays with the current account. It syncs when you switch back to that account."))
        let lines = work.summaryLines + [stays, String(localized: .settings("It is not added to the other account."))]
        return lines.joined(separator: "\n")
    }
}

extension AppModel {
    func currentUnsyncedWork() async -> UnsyncedWork {
        guard let engine = library?.engine else { return UnsyncedWork() }
        return await engine.unsyncedWork()
    }

    /// SYS-05: a switch warns when work has not synced. That work stays with the account it
    /// belongs to; the other account never receives it.
    func requestSwitch(to account: LocalAccount) async {
        guard account.userID != currentAccount?.userID else { return }
        let work = await currentUnsyncedWork()
        if work.isEmpty {
            await switchTo(account)
        } else {
            pendingSwitch = PendingSwitch(account: account, work: work)
        }
    }

    /// Deletes the signed-in account (`03` Account deletion). The server request comes first.
    /// Only when it is accepted does this Mac close the account and remove its data; the other
    /// accounts on this Mac stay. A wrong email or a failed request changes nothing.
    func deleteAccount(confirmEmail: String) async -> AccountDeletionResult {
        guard let auth, let switcher, let library else { return .failed }
        let userID = library.engine.userID
        let outcome: AccountDeparture.DeletionRequest
        do {
            outcome = try await AccountDeparture.requestDeletion(remote: library.remote, confirmEmail: confirmEmail)
        } catch {
            fail(error, event: "delete_account_failed")
            return .failed
        }
        guard outcome == .requested else { return .emailMismatch }
        await closeLibrary()
        do {
            try await switcher.close()
            try await auth.removeAccount(userID)
        } catch {
            fail(error, event: "remove_account_failed")
        }
        setSignedOut()
        return .deleted
    }

    // MARK: - Onboarding

    /// First run: no account here, onboarding not done. DEBUG builds can skip it with
    /// `SAVER_SKIP_ONBOARDING`, for UI tests.
    func evaluateOnboarding() {
        let hasAccounts = ((try? auth?.registry.accounts()) ?? []).isEmpty == false
        let done = localSettings?.load().onboardingCompleted ?? true
        onboardingPending = !(environment?.skipOnboarding ?? true) && !done && !hasAccounts
    }

    func completeOnboarding() {
        onboardingPending = false
        localSettings?.update { $0.onboardingCompleted = true }
    }
}
