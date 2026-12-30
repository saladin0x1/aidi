// Windows that show a guest's screen (ADR 0014).
//
// Watch only: a guest never gets a keyboard, a pointer, or a clipboard, so the
// window has nothing to send. Closing it does not touch the guest.
//
// AppKit works only on the main thread. That thread sleeps until the first
// window is asked for, so a session without windows never starts AppKit.
import AppKit
import Virtualization

private let firstWindow = DispatchSemaphore(value: 0)
/// Only the main thread uses this.
private var windows: [String: NSWindow] = [:]

/// Opens the window of a guest, or brings it to the front.
func showWindow(_ id: String, _ machine: VZVirtualMachine) {
	DispatchQueue.main.async {
		let window = windows[id] ?? makeWindow(id, machine)
		windows[id] = window
		window.orderFrontRegardless()
	}
	firstWindow.signal()
}

func closeWindow(_ id: String) {
	DispatchQueue.main.async {
		guard let window = windows.removeValue(forKey: id) else { return }
		(window.contentView as? VZVirtualMachineView)?.virtualMachine = nil
		window.close()
	}
}

private func makeWindow(_ id: String, _ machine: VZVirtualMachine) -> NSWindow {
	let size = NSSize(width: screenWidth, height: screenHeight)
	let view = VZVirtualMachineView(frame: NSRect(origin: .zero, size: size))
	view.virtualMachine = machine
	let window = NSWindow(
		contentRect: view.frame, styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false
	)
	// The guest draws everything below the title. The title is Aïdi's.
	window.title = "Aïdi \(id): watch only"
	window.contentView = view
	window.contentAspectRatio = size
	window.isReleasedWhenClosed = false
	window.center()
	return window
}

/// Runs AppKit on the main thread once a window is wanted. Never returns.
func runWindows() -> Never {
	firstWindow.wait()
	// No Dock icon and no menu, so nothing here can quit the helper and its guests.
	NSApplication.shared.setActivationPolicy(.accessory)
	NSApplication.shared.run()
	fatalError("AppKit stopped")
}
