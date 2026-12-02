import SwiftUI

/// Google sign-in (SYS-02). DEBUG builds, and Release builds with the `SAVER_EMAIL_SIGN_IN`
/// condition (`apple/project.yml`), also offer email and password; other builds have no form.
struct SignInView: View {
    @Environment(AppModel.self) private var model
    var isSheet = false
    #if DEBUG || SAVER_EMAIL_SIGN_IN
        @State private var email = ""
        @State private var password = ""
    #endif

    var body: some View {
        VStack(spacing: 16) {
            Text("Saver")
                .font(.largeTitle.bold())
            Text("Sign in with the Google account that holds your library.")
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
            Button {
                Task { await model.signInWithGoogle() }
            } label: {
                Label("Sign in with Google", systemImage: "person.crop.circle")
                    .frame(minWidth: 220)
            }
            .controlSize(.large)
            .buttonStyle(.borderedProminent)
            .disabled(model.busy)
            .accessibilityIdentifier("signin.google")
            #if DEBUG || SAVER_EMAIL_SIGN_IN
                testUserForm
            #endif
            if let message = model.errorMessage {
                Text(message)
                    .foregroundStyle(.red)
                    .accessibilityIdentifier("signin.error")
            }
            if isSheet {
                Button("Cancel") { model.signInPresented = false }
                    .keyboardShortcut(.cancelAction)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    #if DEBUG || SAVER_EMAIL_SIGN_IN
        private var testUserForm: some View {
            GroupBox("Test user (local stack)") {
                VStack(alignment: .leading, spacing: 8) {
                    TextField("Email", text: $email)
                        .textContentType(.username)
                        .accessibilityIdentifier("signin.email")
                    SecureField("Password", text: $password)
                        .accessibilityIdentifier("signin.password")
                    Button("Sign In") {
                        Task { await model.signIn(email: email, password: password) }
                    }
                    .disabled(model.busy || email.isEmpty || password.isEmpty)
                    .keyboardShortcut(.defaultAction)
                    .accessibilityIdentifier("signin.submit")
                }
                .padding(4)
            }
            .frame(maxWidth: 320)
        }
    #endif
}
