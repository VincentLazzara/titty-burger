import Foundation
import SaverCore

/// The texts of reminders on the Mac (table `Reminders`, Simplified Technical English). The
/// APNs alert loc-keys (`reminder_push_*`) are in `Localizable.xcstrings`, where macOS reads them.
enum RemindersText {
    static let header = String(localized: "Reminders", table: "Reminders")
    static let add = String(localized: "Add Reminder", table: "Reminders")
    static let newTitle = String(localized: "New Reminder", table: "Reminders")
    static let editTitle = String(localized: "Edit Reminder", table: "Reminders")
    static let edit = String(localized: "Edit", table: "Reminders")
    static let delete = String(localized: "Delete", table: "Reminders")
    static let save = String(localized: "Save", table: "Reminders")
    static let cancel = String(localized: "Cancel", table: "Reminders")
    static let close = String(localized: "Close", table: "Reminders")
    static let when = String(localized: "Remind me", table: "Reminders")
    static let atTime = String(localized: "At a time", table: "Reminders")
    static let time = String(localized: "Time", table: "Reminders")
    static let devices = String(localized: "Devices", table: "Reminders")
    static let allDevices = String(localized: "All my Apple devices", table: "Reminders")
    static let passed = String(localized: "Reminder passed", table: "Reminders")
    static let none = String(localized: "No reminders. Add one to get an alert before the auction ends.", table: "Reminders")
    static let noAnchor = String(
        localized: "The end time is not known, so a time before the end is not available. Set a time, or correct the end time.",
        table: "Reminders")
    static let pastTime = String(localized: "This time has passed. Select a later time.", table: "Reminders")
    static let noDevice = String(localized: "Select one or more devices.", table: "Reminders")
    static let openSettings = String(localized: "Open System Settings", table: "Reminders")
    static let addEllipsis = String(localized: "Add Reminder…", table: "Reminders")
    static let continueTitle = String(localized: "Continue", table: "Reminders")
    static let notNow = String(localized: "Not Now", table: "Reminders")
    static let ok = String(localized: "OK", table: "Reminders")
    static let thisDevice = String(localized: "this Mac", table: "Reminders")
    static let untitled = String(localized: "Saved item", table: "Reminders")
    static let due = String(localized: "Reminder is due", table: "Reminders")
    static let pending = String(localized: "Not synced yet. The time can change when the server confirms it.", table: "Reminders")

    static func before(seconds: Int, anchor: ReminderAnchor) -> String {
        let span = duration(seconds)
        return anchor == .startsAt
            ? String(localized: "\(span) before the start", table: "Reminders")
            : String(localized: "\(span) before the end", table: "Reminders")
    }

    static func at(_ date: Date) -> String {
        String(localized: "At \(dateTime(date))", table: "Reminders")
    }

    static func alertAt(_ date: Date) -> String {
        String(localized: "Alert at \(dateTime(date))", table: "Reminders")
    }

    static func endTimeChanged(_ date: Date) -> String {
        String(localized: "End time changed (\(dateTime(date))). Reminders before the end moved with it.", table: "Reminders")
    }

    static func notificationsOff(_ device: String) -> String {
        String(localized: "Notifications are off on \(device)", table: "Reminders")
    }

    /// One device's line under a reminder (`04`: a miss is never silent).
    static func state(_ state: ReminderList.DeviceState) -> String? {
        let name = state.isThisDevice ? thisDevice : (state.device.name ?? String(localized: "Unnamed device", table: "Reminders"))
        switch state.state {
        case .waiting: return nil
        case .scheduledHere: return String(localized: "Scheduled on \(name)", table: "Reminders")
        case .local: return String(localized: "Alert on \(name)", table: "Reminders")
        case .sending: return String(localized: "Sending to \(name)", table: "Reminders")
        case .sent: return String(localized: "Sent to \(name) by push", table: "Reminders")
        case .missed: return String(localized: "Did not reach \(name)", table: "Reminders")
        case .notificationsOff: return notificationsOff(name)
        }
    }

    // MARK: - Notification text (`04`)

    static func duration(_ seconds: Int) -> String {
        Duration.seconds(seconds).formatted(.units(allowed: [.hours, .minutes], width: .abbreviated))
    }

    static func dateTime(_ date: Date) -> String {
        Calendar.current.isDateInToday(date)
            ? date.formatted(date: .omitted, time: .shortened) : date.formatted(date: .abbreviated, time: .shortened)
    }

    /// "<title>" / "Ends in 30 min", "Current bid $100 · updated 4:05 PM", "End time as of 4:05 PM".
    static let notification: ReminderTextFormatter = { content in
        var lines: [String] = []
        switch content.lead {
        case let .endsIn(seconds): lines.append(String(localized: "Ends in \(duration(seconds))", table: "Reminders"))
        case let .startsIn(seconds): lines.append(String(localized: "Starts in \(duration(seconds))", table: "Reminders"))
        case .due: lines.append(due)
        }
        if let bid = content.bid {
            let amount = ListingFormat.money(bid)
            if let updated = content.bidUpdatedAt {
                lines.append(
                    String(localized: "Current bid \(amount) · updated \(dateTime(updated))", table: "Reminders"))
            } else {
                lines.append(String(localized: "Current bid \(amount)", table: "Reminders"))
            }
        }
        if let asOf = content.endTimeAsOf {
            lines.append(String(localized: "End time as of \(dateTime(asOf))", table: "Reminders"))
        }
        return (content.title ?? untitled, lines.joined(separator: "\n"))
    }
}
