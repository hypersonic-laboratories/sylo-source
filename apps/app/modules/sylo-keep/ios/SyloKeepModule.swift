// Keeps the app running for a short trip to the background while a live view is held: iOS lets an app that asked for a background task keep running
// (and its sockets alive) until the task ends or its expiration handler runs. See index.ts for the contract.
// The task is begun the moment a view is held, while the app is in front (its clock runs only once the app is in the background), so it never has to be
// begun in the background. The grace is a timer armed when the app leaves the front.
// Everything here runs on the main queue, where UIKit's lifecycle and beginBackgroundTask belong.
import ExpoModulesCore
import UIKit

private let graceMs = 30_000.0
/// What the system's budget must still hold when the grace's timer ends the task: the 2 s the app is given for its goodbyes, and a margin of 3 s.
private let closeSeconds = 2.0
private let marginSeconds = 3.0

public class SyloKeepModule: Module {
  private var holding = false
  private var background = false
  /// This trip's grace was kept and is over: no new task until the app has been in front.
  private var spent = false
  private var task: UIBackgroundTaskIdentifier = .invalid
  private var timer: DispatchSourceTimer?
  /// The cover over the key window while the app is inactive with a view held (the app switcher's snapshot): native, so it is up before the system takes the snapshot.
  private var cover: UIView?
  private var observers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("SyloKeep")

    Constants(["graceMs": graceMs])
    Events("onGraceOver")

    OnCreate {
      let center = NotificationCenter.default
      self.observers = [
        center.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { _ in self.setCover(true) },
        center.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in self.setCover(false) },
      ]
    }

    // The iPhone keeps no frame of its own to give back: the stills are the fallback there, and the native cover below is what the app switcher shows.
    AsyncFunction("lastFrame") { (_: String) -> String? in nil }

    // A synchronous function has no `runOnQueue` (only an AsyncFunction does): the word is carried to the main queue, in the order it was said, where the
    // lifecycle events and beginBackgroundTask run.
    Function("setHolding") { (value: Bool) in
      DispatchQueue.main.async {
        self.holding = value
        if value {
          self.begin()
        } else {
          self.end()
        }
      }
    }

    OnAppEntersBackground {
      self.background = true
      self.spent = false
      self.begin()
      self.arm()
    }

    OnAppEntersForeground {
      self.background = false
      self.spent = false
      self.timer?.cancel()
      self.timer = nil
      if !self.holding {
        self.end()
      }
    }

    OnDestroy {
      self.end()
      self.setCover(false)
      for observer in self.observers {
        NotificationCenter.default.removeObserver(observer)
      }
      self.observers = []
    }
  }

  /// The app is about to be inactive (the app switcher, the control centre, a call): while a view is held, a plain canvas goes over the key window at once, so the
  /// system's snapshot never holds the page (a mail, a bank, a checkout), and it goes the moment the app is active again. No JavaScript is involved.
  private func setCover(_ on: Bool) {
    if !on {
      cover?.removeFromSuperview()
      cover = nil
      return
    }
    guard holding, cover == nil else { return }
    let window = UIApplication.shared.connectedScenes
      .compactMap { ($0 as? UIWindowScene)?.windows.first(where: { $0.isKeyWindow }) }
      .first
    guard let window = window else { return }
    let view = UIView(frame: window.bounds)
    view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.isUserInteractionEnabled = false
    // the app's canvas colour (design/tokens.ts)
    view.backgroundColor = window.traitCollection.userInterfaceStyle == .dark ? UIColor(red: 11 / 255, green: 11 / 255, blue: 12 / 255, alpha: 1) : .white
    window.addSubview(view)
    cover = view
  }

  /// A view is held: the task begins (in front, or in the background while this trip's grace is not over).
  private func begin() {
    guard holding, task == .invalid, !(background && spent) else { return }
    task = UIApplication.shared.beginBackgroundTask(withName: "sylo-keep") {
      // The system's own end of the task, called shortly before its time is out: JavaScript is told, and the task ends here, before this returns. A task
      // that is not ended in the handler terminates the app.
      if self.background && self.task != .invalid {
        self.spent = true
        self.sendEvent("onGraceOver", [:])
      }
      self.end()
    }
    if background {
      arm()
    }
  }

  /// The app left the front: the grace, cut to what the system's budget leaves (`backgroundTimeRemaining`) less the goodbye and a margin, so the task ends inside it.
  private func arm() {
    guard background, task != .invalid, timer == nil else { return }
    let remaining = UIApplication.shared.backgroundTimeRemaining
    let budgetMs = remaining.isFinite ? max(0, (remaining - closeSeconds - marginSeconds) * 1000) : graceMs
    let source = DispatchSource.makeTimerSource(queue: .main)
    source.schedule(deadline: .now() + .milliseconds(Int(min(graceMs, budgetMs))))
    source.setEventHandler { self.over() }
    source.resume()
    timer = source
  }

  /// The grace is over: JavaScript is told once, then the task ends (2 s later, so it can send its goodbyes and close its sockets).
  private func over() {
    guard task != .invalid, background else { return }
    spent = true
    sendEvent("onGraceOver", [:])
    timer?.cancel()
    timer = nil
    let ending = task
    DispatchQueue.main.asyncAfter(deadline: .now() + .seconds(Int(closeSeconds))) {
      if self.task == ending {
        self.end()
      }
    }
  }

  /// Nothing is held, or the grace is over: the task and its timer go.
  private func end() {
    timer?.cancel()
    timer = nil
    if task != .invalid {
      let ending = task
      task = .invalid
      UIApplication.shared.endBackgroundTask(ending)
    }
  }
}
