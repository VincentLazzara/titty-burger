import Foundation
#if os(iOS)
import os
#endif

/// Samples this process's memory footprint every 20 ms and keeps the peak.
/// `phys_footprint` is the number the system compares with the extension memory limit.
public final class MemoryProbe {
    public struct Mark: Codable {
        public let stage: String
        public let tMs: Double
        public let footprintMB: Double
        public let availableMB: Double?
    }

    public struct Summary: Codable {
        public let peakFootprintMB: Double
        public let startFootprintMB: Double
        public let minAvailableMB: Double?
        public let estimatedLimitMB: Double?
        public let marks: [Mark]
    }

    private let lock = NSLock()
    private var peak: UInt64 = 0
    private var minAvailable: UInt64?
    private var marks: [Mark] = []
    private var timer: DispatchSourceTimer?
    private let started = DispatchTime.now()
    private let startFootprint: UInt64
    private let startAvailable: UInt64?

    public init() {
        startFootprint = Self.footprint()
        startAvailable = Self.available()
        peak = startFootprint
    }

    public func start() {
        let t = DispatchSource.makeTimerSource(queue: DispatchQueue(label: "s3.memprobe", qos: .userInteractive))
        t.schedule(deadline: .now(), repeating: .milliseconds(20))
        t.setEventHandler { [weak self] in self?.sample() }
        t.resume()
        timer = t
        mark("probe-start")
    }

    private func sample() {
        let f = Self.footprint()
        let a = Self.available()
        lock.lock()
        defer { lock.unlock() }
        peak = max(peak, f)
        if let a { minAvailable = min(minAvailable ?? a, a) }
    }

    public func mark(_ stage: String) {
        sample()
        let ms = Double(DispatchTime.now().uptimeNanoseconds - started.uptimeNanoseconds) / 1_000_000
        lock.lock()
        marks.append(Mark(stage: stage, tMs: ms, footprintMB: Self.mb(Self.footprint()), availableMB: Self.available().map(Self.mb)))
        lock.unlock()
    }

    public func stop() -> Summary {
        timer?.cancel()
        sample()
        lock.lock()
        defer { lock.unlock() }
        let limit = startAvailable.map { Self.mb($0 + startFootprint) }
        return Summary(
            peakFootprintMB: Self.mb(peak),
            startFootprintMB: Self.mb(startFootprint),
            minAvailableMB: minAvailable.map(Self.mb),
            estimatedLimitMB: limit,
            marks: marks
        )
    }

    public static func mb(_ bytes: UInt64) -> Double { (Double(bytes) / 1_048_576 * 10).rounded() / 10 }

    public static func footprint() -> UInt64 {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let kr = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return kr == KERN_SUCCESS ? info.phys_footprint : 0
    }

    /// Bytes this process can still allocate before the system terminates it. Only meaningful on iOS.
    public static func available() -> UInt64? {
        #if os(iOS)
        return UInt64(os_proc_available_memory())
        #else
        return nil
        #endif
    }
}
