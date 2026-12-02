import AppKit
import SaverCore
import SwiftUI

/// Reminders in the record of an auction item (SHOP-05, DEC-07): presets before the end (or the
/// start of a live sale), an absolute time, target devices, and per-device delivery state. The
/// first reminder asks for the notification permission after it says why (`04`).
struct ReminderSection: View {
    @Environment(AppModel.self) private var app
    @State private var model: ReminderListModel
    @State private var editing: ReminderEditor.Target?
    @State private var permission: NotificationPermission = .unknown
    @State private var askPermission = false
    @State private var deniedPresented = false

    init(itemID: EntityID, engine: SyncEngine) {
        _model = State(initialValue: ReminderListModel(itemID: itemID, engine: engine))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(RemindersText.header).font(.headline)
                Spacer()
                Button(RemindersText.addEllipsis) { editing = .new }
                    .accessibilityIdentifier("reminders.add")
            }
            if let list = model.list {
                if let changed = list.endsAtChangedAt {
                    Label(RemindersText.endTimeChanged(changed), systemImage: "clock.arrow.circlepath")
                        .foregroundStyle(.orange)
                        .accessibilityIdentifier("reminders.endChanged")
                }
                if permission == .denied {
                    HStack {
                        Text(RemindersText.notificationsOff(RemindersText.thisDevice))
                        Button(RemindersText.openSettings) { NSWorkspace.shared.open(MacPermission.notifications.settingsURL) }
                    }
                    .accessibilityElement(children: .contain)  // its children keep their own identifiers
                    .accessibilityIdentifier("reminders.notificationsOff")
                }
                if list.rows.isEmpty {
                    Text(RemindersText.none).foregroundStyle(.secondary)
                }
                ForEach(list.rows) { row in
                    ReminderRowView(row: row, list: list, edit: { editing = .existing(row) }, delete: {
                        Task { await model.delete(row.id) }
                    })
                }
                if let error = model.writeError {
                    Text(error).font(.caption).foregroundStyle(.red)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reminders")
        .sheet(item: $editing) { target in
            if let list = model.list {
                ReminderEditor(target: target, list: list) { draft, id in
                    await model.save(draft, id: id)
                    if id == nil, await SystemReminderCenter.permission() == .unknown { askPermission = true }
                }
            }
        }
        .alert(MacPermission.notifications.title, isPresented: $askPermission) {
            Button(RemindersText.continueTitle) {
                Task {
                    if let push = app.push {
                        permission = await push.requestPermission()
                    } else {
                        permission = await SystemReminderCenter.permission()
                    }
                    deniedPresented = permission == .denied
                }
            }
            Button(RemindersText.notNow, role: .cancel) {}
        } message: {
            Text(MacPermission.notifications.reason)
        }
        .alert(MacPermission.notifications.title, isPresented: $deniedPresented) {
            Button(RemindersText.openSettings) { NSWorkspace.shared.open(MacPermission.notifications.settingsURL) }
            Button(RemindersText.ok, role: .cancel) {}
        } message: {
            Text(MacPermission.notifications.deniedMessage)
        }
        .task {
            model.start()
            permission = await SystemReminderCenter.permission()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { permission = await SystemReminderCenter.permission() }
        }
        .onDisappear { model.stop() }
    }
}

struct ReminderRowView: View {
    let row: ReminderList.Row
    let list: ReminderList
    let edit: () -> Void
    let delete: () -> Void

    var body: some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 3) {
                Text(Self.summary(row.reminder, list: list))
                if row.passed {
                    Text(RemindersText.passed).foregroundStyle(.secondary)
                } else if let fireAt = row.fireAt {
                    Text(RemindersText.alertAt(fireAt)).foregroundStyle(.secondary)
                } else {
                    Text(RemindersText.noAnchor).foregroundStyle(.secondary)
                }
                ForEach(row.deliveries) { state in
                    if let text = RemindersText.state(state) {
                        Text(text)
                            .font(.caption)
                            .foregroundStyle(state.state == .missed || state.state == .notificationsOff ? .orange : .secondary)
                            .help(state.error ?? "")
                    }
                }
            }
            Spacer()
            Button(RemindersText.edit, action: edit)
                .accessibilityIdentifier("reminder.edit")
            Button(RemindersText.delete, role: .destructive, action: delete)
                .accessibilityIdentifier("reminder.delete")
        }
        .padding(8)
        .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("reminder.row")
    }

    static func summary(_ reminder: Reminder, list: ReminderList) -> String {
        if reminder.kind == .absolute, let at = reminder.fireAtRequested { return RemindersText.at(at) }
        return RemindersText.before(
            seconds: reminder.leadSeconds ?? list.defaultLeadSeconds,
            anchor: ReminderPlanner.anchor(reminder, kind: list.auction?.kind))
    }
}

/// The reminder sheet: a preset or an absolute time, and the devices. Defaults come from
/// Settings > Reminders (`user_settings`).
struct ReminderEditor: View {
    enum Target: Identifiable {
        case new
        case existing(ReminderList.Row)

        var id: String {
            switch self {
            case .new: "new"
            case let .existing(row): row.id.string
            }
        }
    }

    /// DEC-07 presets, in seconds before the anchor.
    static let presets = [3600, 1800, 600]

    let target: Target
    let list: ReminderList
    let save: (ReminderDraft, EntityID?) async -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var lead: Int?
    @State private var date: Date
    @State private var allDevices: Bool
    @State private var selected: Set<EntityID>
    @State private var saving = false

    init(target: Target, list: ReminderList, save: @escaping (ReminderDraft, EntityID?) async -> Void) {
        self.target = target
        self.list = list
        self.save = save
        var lead: Int? = list.defaultLeadSeconds
        var date = list.fireAt(beforeSeconds: list.defaultLeadSeconds) ?? Date().addingTimeInterval(3600)
        var devices = list.defaultDevices
        if case let .existing(row) = target {
            devices = row.reminder.devices
            if row.reminder.kind == .absolute {
                lead = nil
                date = row.reminder.fireAtRequested ?? date
            } else {
                lead = row.reminder.leadSeconds ?? list.defaultLeadSeconds
            }
        }
        if list.fireAt(beforeSeconds: 0) == nil { lead = nil }
        _lead = State(initialValue: lead)
        _date = State(initialValue: date)
        _allDevices = State(initialValue: devices == nil)
        _selected = State(initialValue: Set(devices ?? list.devices.map(\.id)))
    }

    private var choices: [Int] { Array(Set(Self.presets + [list.defaultLeadSeconds] + [lead].compactMap { $0 })).sorted(by: >) }

    private var problem: String? {
        if let lead {
            guard let fireAt = list.fireAt(beforeSeconds: lead) else { return RemindersText.noAnchor }
            if fireAt <= Date() { return RemindersText.pastTime }
        } else if date <= Date() {
            return RemindersText.pastTime
        }
        if !allDevices && selected.isEmpty { return RemindersText.noDevice }
        return nil
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(isNew ? RemindersText.newTitle : RemindersText.editTitle).font(.headline)
            Form {
                Picker(RemindersText.when, selection: $lead) {
                    ForEach(choices, id: \.self) { seconds in
                        Text(RemindersText.before(seconds: seconds, anchor: list.anchor)).tag(Int?.some(seconds))
                    }
                    Text(RemindersText.atTime).tag(Int?.none)
                }
                .pickerStyle(.radioGroup)
                .accessibilityIdentifier("reminder.when")
                if lead == nil {
                    DatePicker(RemindersText.time, selection: $date, in: Date()...)
                        .accessibilityIdentifier("reminder.date")
                } else if let lead, let fireAt = list.fireAt(beforeSeconds: lead) {
                    LabeledContent(RemindersText.time, value: RemindersText.alertAt(fireAt))
                }
                Toggle(RemindersText.allDevices, isOn: $allDevices)
                    .accessibilityIdentifier("reminder.allDevices")
                if !allDevices {
                    ForEach(list.devices) { device in
                        Toggle(
                            device.id == list.thisDevice ? RemindersText.thisDevice : device.name ?? "",
                            isOn: Binding(
                                get: { selected.contains(device.id) },
                                set: { on in if on { selected.insert(device.id) } else { selected.remove(device.id) } }))
                    }
                }
            }
            if list.fireAt(beforeSeconds: 0) == nil {
                Text(RemindersText.noAnchor).font(.caption).foregroundStyle(.secondary)
            }
            if let problem { Text(problem).foregroundStyle(.orange) }
            HStack {
                Spacer()
                Button(RemindersText.cancel, role: .cancel) { dismiss() }
                    .keyboardShortcut(.cancelAction)
                Button(RemindersText.save) {
                    saving = true
                    Task {
                        await save(draft, existingID)
                        dismiss()
                    }
                }
                .keyboardShortcut(.defaultAction)
                .disabled(problem != nil || saving)
                .accessibilityIdentifier("reminder.save")
            }
        }
        .padding(20)
        .frame(width: 420)
    }

    private var isNew: Bool {
        if case .new = target { return true }
        return false
    }

    private var existingID: EntityID? {
        if case let .existing(row) = target { return row.id }
        return nil
    }

    private var draft: ReminderDraft {
        let devices = allDevices ? nil : list.devices.map(\.id).filter(selected.contains)
        if let lead { return ReminderDraft(when: .before(seconds: lead, anchor: list.anchor), devices: devices) }
        return ReminderDraft(when: .at(date), devices: devices)
    }
}
