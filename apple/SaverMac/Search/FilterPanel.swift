import SaverCore
import SwiftUI

/// Type, collection, date and color filters (LIB-07). They combine with each other, the words and
/// the sidebar choice.
struct FilterPanel: View {
    @Bindable var model: LibrarySearchModel
    let collections: [CollectionEntry]

    static let types: [ItemType] = [
        .image, .snip, .note, .bookmark, .link, .text, .file, .product, .auction, .article, .video,
    ]

    var body: some View {
        Form {
            Section(SearchStrings.type) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 110), alignment: .leading)], alignment: .leading) {
                    ForEach(Self.types, id: \.self) { type in
                        Toggle(CardText.type(type), isOn: typeBinding(type))
                            .accessibilityIdentifier("search.type.\(type.rawValue)")
                    }
                }
            }
            Section(SearchStrings.collection) {
                Picker(SearchStrings.collection, selection: $model.criteria.collectionID) {
                    Text(SearchStrings.anyCollection).tag(EntityID?.none)
                    ForEach(collections) { collection in
                        Text(collection.parentID == nil ? collection.name : "    " + collection.name)
                            .tag(EntityID?.some(collection.id))
                    }
                }
                .labelsHidden()
                .accessibilityIdentifier("search.collection")
            }
            Section(SearchStrings.date) {
                Picker(SearchStrings.date, selection: dateChoice) {
                    Text(SearchStrings.anyTime).tag(DateChoice.any)
                    ForEach(DatePreset.allCases, id: \.self) { preset in
                        Text(SearchStrings.title(preset)).tag(DateChoice.preset(preset))
                    }
                    Text(SearchStrings.customRange).tag(DateChoice.custom)
                }
                .labelsHidden()
                .accessibilityIdentifier("search.date")
                if case .range = model.criteria.dates {
                    DatePicker(SearchStrings.from, selection: rangeBinding(from: true), displayedComponents: .date)
                        .accessibilityIdentifier("search.date.from")
                    DatePicker(SearchStrings.to, selection: rangeBinding(from: false), displayedComponents: .date)
                        .accessibilityIdentifier("search.date.to")
                }
            }
            Section(SearchStrings.color) {
                LazyVGrid(columns: Array(repeating: GridItem(.fixed(26), spacing: 6), count: 8), spacing: 6) {
                    ForEach(ColorBucket.allCases, id: \.self) { bucket in
                        Swatch(bucket: bucket, selected: model.criteria.colors.contains(bucket)) {
                            if model.criteria.colors.contains(bucket) {
                                model.criteria.colors.remove(bucket)
                            } else {
                                model.criteria.colors.insert(bucket)
                            }
                        }
                    }
                }
            }
            Button(SearchStrings.clearFilters) {
                model.criteria = SearchCriteria(text: model.criteria.text)
            }
            .disabled(!model.criteria.hasFilters)
            .accessibilityIdentifier("search.clearFilters")
        }
        .formStyle(.grouped)
        .frame(width: 400)
        .fixedSize(horizontal: false, vertical: true)
    }

    enum DateChoice: Hashable {
        case any, preset(DatePreset), custom
    }

    private var dateChoice: Binding<DateChoice> {
        Binding(
            get: {
                switch model.criteria.dates {
                case nil: .any
                case let .preset(preset): .preset(preset)
                case .range: .custom
                }
            },
            set: { choice in
                switch choice {
                case .any: model.criteria.dates = nil
                case let .preset(preset): model.criteria.dates = .preset(preset)
                case .custom:
                    guard case .range = model.criteria.dates else {
                        let today = Date()
                        model.criteria.dates = .range(
                            from: Calendar.current.date(byAdding: .day, value: -30, to: today), to: today)
                        return
                    }
                }
            })
    }

    private func rangeBinding(from: Bool) -> Binding<Date> {
        Binding(
            get: {
                guard case let .range(start, end) = model.criteria.dates else { return Date() }
                return (from ? start : end) ?? Date()
            },
            set: { date in
                guard case let .range(start, end) = model.criteria.dates else { return }
                model.criteria.dates = from ? .range(from: date, to: end) : .range(from: start, to: date)
            })
    }

    private func typeBinding(_ type: ItemType) -> Binding<Bool> {
        Binding(
            get: { model.criteria.types.contains(type) },
            set: { on in
                if on { model.criteria.types.insert(type) } else { model.criteria.types.remove(type) }
            })
    }
}

/// One color bucket: the swatch, checked when selected.
private struct Swatch: View {
    let bucket: ColorBucket
    let selected: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            Circle()
                .fill(Color(swatchHex: bucket.swatch))
                .overlay(Circle().strokeBorder(.separator, lineWidth: 1))
                .overlay {
                    if selected {
                        Image(systemName: "checkmark")
                            .font(.caption.bold())
                            .foregroundStyle(bucket == .white ? Color.black : Color.white)
                    }
                }
                .frame(width: 22, height: 22)
                .padding(2)
                .overlay(Circle().strokeBorder(selected ? Color.accentColor : .clear, lineWidth: 2))
        }
        .buttonStyle(.plain)
        .help(SearchStrings.title(bucket))
        .accessibilityLabel(SearchStrings.title(bucket))
        .accessibilityAddTraits(selected ? .isSelected : [])
        .accessibilityIdentifier("search.color.\(bucket.rawValue)")
    }
}

extension Color {
    /// `#rrggbb`; black when the value is not one.
    fileprivate init(swatchHex hex: String) {
        let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
        self.init(
            red: Double((value >> 16) & 0xff) / 255, green: Double((value >> 8) & 0xff) / 255,
            blue: Double(value & 0xff) / 255)
    }
}
