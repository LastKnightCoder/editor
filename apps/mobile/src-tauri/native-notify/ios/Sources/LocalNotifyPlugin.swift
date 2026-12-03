import Foundation
import Tauri
import UIKit
import UserNotifications
import WebKit

struct ScheduleArgs: Decodable {
  let items: [ReminderEntry]
  let owners: [String]
  let snoozeMinutes: Int?
}

struct SnoozeArgs: Decodable {
  let item: ReminderEntry
}

struct OwnerArgs: Decodable {
  let owner: String
}

struct BannerArgs: Decodable {
  let enabled: Bool
}

/// 立即发出、不排期的通知（反馈回复）
struct PostArgs: Decodable {
  let key: String
  let owner: String?
  let title: String
  let body: String?
}

private let idPrefix = "tau.reminder."
private let feedbackPrefix = "tau.feedback."
private let actionsKey = "tau.local-notify.actions"
private let snoozeKey = "tau.local-notify.snooze-minutes"
private let categoriesKey = "tau.local-notify.category-snapshots"
private let diagnosticsKey = "tau.local-notify.diagnostics"
private let diagnosticsLock = NSLock()

private func recordDiagnostic(_ message: String, level: String = "info") {
  diagnosticsLock.lock()
  defer { diagnosticsLock.unlock() }
  var rows = UserDefaults.standard.array(forKey: diagnosticsKey) as? [[String: Any]] ?? []
  rows.append(["at": Int64(Date().timeIntervalSince1970 * 1000), "level": level, "message": message])
  let removed = max(0, rows.count - 256)
  if removed > 0 {
    let key = diagnosticsKey + ".dropped"
    UserDefaults.standard.set(UserDefaults.standard.integer(forKey: key) + removed, forKey: key)
  }
  UserDefaults.standard.set(Array(rows.suffix(256)), forKey: diagnosticsKey)
}

private func takeDiagnostics() -> [[String: Any]] {
  diagnosticsLock.lock()
  defer { diagnosticsLock.unlock() }
  var rows = UserDefaults.standard.array(forKey: diagnosticsKey) as? [[String: Any]] ?? []
  let key = diagnosticsKey + ".dropped"
  let dropped = UserDefaults.standard.integer(forKey: key)
  if dropped > 0 {
    rows.append(["at": Int64(Date().timeIntervalSince1970 * 1000), "level": "warn",
                 "message": "diagnostics-truncated dropped=\(dropped)"])
  }
  UserDefaults.standard.removeObject(forKey: diagnosticsKey)
  UserDefaults.standard.removeObject(forKey: key)
  return rows
}

/// 「稍后提醒」间隔（分钟），由前端随排期写入；通知按钮在 App 未运行时也要用到
private func snoozeMinutes() -> Int {
  let value = UserDefaults.standard.integer(forKey: snoozeKey)
  return value > 0 ? value : 10
}

/// 系统通知只认我们自己排的请求（identifier 前缀），不碰其他来源的通知。
/// 通知动作一律先入队再提醒前端来取：冷启动时前端尚未监听，直接派发会丢。
class LocalNotifyPlugin: Plugin, UNUserNotificationCenterDelegate {
  private let center = UNUserNotificationCenter.current()
  private var foregroundBanner = false

  override init() {
    super.init()
    // 插件在应用启动阶段注册：此时设代理才能收到冷启动时的通知点击
    center.delegate = self
    registerCategories()
  }

  /// 保留旧类别与历史快照变体，新增语言或文案不覆盖已排通知的动作标签。
  private func registerCategories(_ entries: [ReminderEntry] = []) {
    let saved = UserDefaults.standard.data(forKey: categoriesKey)
      .flatMap { try? JSONDecoder().decode([ReminderCategorySnapshot].self, from: $0) } ?? []
    let snapshots = ReminderCategorySnapshot.merging(saved, entries: entries)
    if let data = try? JSONEncoder().encode(snapshots) {
      UserDefaults.standard.set(data, forKey: categoriesKey)
    }
    let snooze = UNNotificationAction(
      identifier: "snooze", title: "\(snoozeMinutes()) 分钟后", options: [])
    var categories: Set<UNNotificationCategory> = [
      UNNotificationCategory(
        identifier: "tau.complete",
        actions: [UNNotificationAction(identifier: "done", title: "完成", options: [.foreground]), snooze],
        intentIdentifiers: [], options: []),
      UNNotificationCategory(
        identifier: "tau.ack",
        actions: [UNNotificationAction(identifier: "ack", title: "知道了", options: []), snooze],
        intentIdentifiers: [], options: []),
    ]
    for snapshot in snapshots {
      let later = UNNotificationAction(identifier: "snooze", title: snapshot.snoozeLabel, options: [])
      for actionSet in ["complete", "ack"] {
        guard let identifier = snapshot.identifier(for: actionSet) else { continue }
        let primary = actionSet == "complete"
          ? UNNotificationAction(identifier: "done", title: snapshot.completeLabel, options: [.foreground])
          : UNNotificationAction(identifier: "ack", title: snapshot.ackLabel, options: [])
        categories.insert(UNNotificationCategory(
          identifier: identifier, actions: [primary, later], intentIdentifiers: [], options: []))
      }
    }
    center.setNotificationCategories(categories)
  }

  // MARK: 动作队列

  private func queue(_ payload: [String: Any]) {
    var list = UserDefaults.standard.array(forKey: actionsKey) as? [[String: Any]] ?? []
    list.append(payload)
    UserDefaults.standard.set(list, forKey: actionsKey)
    DispatchQueue.main.async { self.trigger("action", data: [:]) }
  }

  @objc public func takeActions(_ invoke: Invoke) {
    let list = UserDefaults.standard.array(forKey: actionsKey) as? [[String: Any]] ?? []
    UserDefaults.standard.removeObject(forKey: actionsKey)
    // 后台投递由系统完成，恢复时观察仍在通知中心的番茄通知，不把观察当作投递回调。
    center.getDeliveredNotifications { notifications in
      for notification in notifications {
        guard let entry = ReminderEntry.from(notification.request.content.userInfo["entry"]),
          entry.kind == "pomodoro" else { continue }
        let deliveredAt = Int64(notification.date.timeIntervalSince1970 * 1000)
        recordDiagnostic("delivered-observed key=\(entry.key) at=\(entry.at) delivered_at=\(deliveredAt) delay_ms=\(deliveredAt - entry.at)")
      }
      invoke.resolve(["actions": list, "diagnostics": takeDiagnostics()])
    }
  }

  // MARK: 代理

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    // 反馈回复不走前台的「应用内横幅」替代：应用在前台时照常弹系统通知
    let presentAsSystem = {
      if #available(iOS 14.0, *) {
        completionHandler([.banner, .list, .sound])
      } else {
        completionHandler([.alert, .sound])
      }
    }
    if notification.request.identifier.hasPrefix(feedbackPrefix) {
      presentAsSystem()
      return
    }
    guard notification.request.identifier.hasPrefix(idPrefix),
      let entry = ReminderEntry.from(notification.request.content.userInfo["entry"])
    else {
      completionHandler([])
      return
    }
    recordDiagnostic("notification-present key=\(entry.key) at=\(entry.at) route=\(foregroundBanner ? "in-app" : "system")")
    // 前端开启应用内横幅时交给前端展示，避免与系统横幅重复
    if foregroundBanner {
      if let data = JSTypes.coerceDictionaryToJSObject(entry.json as NSDictionary) {
        trigger("delivered", data: data)
      }
      completionHandler([])
      return
    }
    presentAsSystem()
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    defer { completionHandler() }
    let request = response.notification.request
    if request.identifier.hasPrefix(feedbackPrefix),
      response.actionIdentifier == UNNotificationDefaultActionIdentifier,
      let key = request.content.userInfo["feedbackKey"] as? String
    {
      queue([
        "action": "tap", "key": key,
        "owner": request.content.userInfo["feedbackOwner"] as? String ?? key,
      ])
      return
    }
    guard request.identifier.hasPrefix(idPrefix),
      let entry = ReminderEntry.from(request.content.userInfo["entry"])
    else { return }
    recordDiagnostic("notification-action key=\(entry.key) action=\(response.actionIdentifier)")
    switch response.actionIdentifier {
    case UNNotificationDefaultActionIdentifier:
      queue(["action": "tap", "key": entry.key, "owner": entry.owner])
    case "done":
      queue(["action": "done", "key": entry.key, "owner": entry.owner])
    case "snooze":
      snooze(entry)
    default:
      break
    }
  }

  // MARK: 排期

  private func content(_ entry: ReminderEntry) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = entry.title
    content.body = entry.body
    content.sound = .default
    content.categoryIdentifier = entry.categoryIdentifier
    content.threadIdentifier = entry.owner
    content.userInfo = ["entry": entry.json]
    if #available(iOS 15.0, *) { content.interruptionLevel = .timeSensitive }
    return content
  }

  private func add(_ entry: ReminderEntry, trigger: UNNotificationTrigger) {
    center.add(
      UNNotificationRequest(identifier: idPrefix + entry.key, content: content(entry), trigger: trigger)
    ) { error in
      if let error = error as NSError? {
        recordDiagnostic("schedule-entry-failed key=\(entry.key) at=\(entry.at) domain=\(error.domain) code=\(error.code)", level: "warn")
      } else if entry.kind == "pomodoro" {
        recordDiagnostic("schedule-entry-accepted key=\(entry.key) at=\(entry.at)")
      }
    }
  }

  private func calendarTrigger(_ at: Int64) -> UNNotificationTrigger {
    let date = Date(timeIntervalSince1970: TimeInterval(at) / 1000)
    let components = Calendar.current.dateComponents(
      [.year, .month, .day, .hour, .minute, .second], from: date)
    return UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
  }

  private func snooze(_ entry: ReminderEntry) {
    let seconds = TimeInterval(snoozeMinutes() * 60)
    let next = ReminderEntry(
      key: entry.owner + ":snooze", owner: entry.owner, kind: entry.kind, ownerId: entry.ownerId,
      title: entry.title, body: entry.ui?.snoozedBody ?? (entry.detail.isEmpty ? "稍后提醒" : "稍后提醒 · \(entry.detail)"),
      detail: entry.detail, actions: entry.actionSet,
      at: Int64((Date().timeIntervalSince1970 + seconds) * 1000), ui: entry.ui)
    registerCategories([next])
    add(next, trigger: UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false))
  }

  /// 整体替换排期；「稍后提醒」只在归属仍在 owners 里时保留（系统上限 64 条，前端已截断）
  @objc public func schedule(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(ScheduleArgs.self)
    recordDiagnostic("schedule requested=\(args.items.count) pomodoro=\(args.items.filter { $0.kind == "pomodoro" }.count)")
    if let minutes = args.snoozeMinutes, minutes > 0, minutes != snoozeMinutes() {
      UserDefaults.standard.set(min(minutes, 120), forKey: snoozeKey)
    }
    registerCategories(args.items)
    let active = Set(args.owners)
    center.getPendingNotificationRequests { requests in
      var stale: [String] = []
      for request in requests where request.identifier.hasPrefix(idPrefix) {
        let isSnooze = request.identifier.hasSuffix(":snooze")
        let owner = ReminderEntry.from(request.content.userInfo["entry"])?.owner ?? ""
        if !(isSnooze && active.contains(owner)) { stale.append(request.identifier) }
      }
      self.center.removePendingNotificationRequests(withIdentifiers: stale)
      recordDiagnostic("schedule-remove count=\(stale.count)")
      let now = Int64(Date().timeIntervalSince1970 * 1000)
      for entry in args.items where entry.at > now {
        self.add(entry, trigger: self.calendarTrigger(entry.at))
      }
      for entry in args.items where entry.at <= now && entry.kind == "pomodoro" {
        recordDiagnostic("schedule-entry-expired key=\(entry.key) at=\(entry.at) now=\(now)", level: "warn")
      }
      self.resolveState(invoke)
    }
  }

  @objc public func snooze(_ invoke: Invoke) throws {
    snooze(try invoke.parseArgs(SnoozeArgs.self).item)
    invoke.resolve()
  }

  /// 事项已完成：撤销它的待响提醒与已送达的通知
  @objc public func cancelOwner(_ invoke: Invoke) throws {
    let owner = try invoke.parseArgs(OwnerArgs.self).owner
    let matches: (UNNotificationRequest) -> Bool = {
      $0.identifier.hasPrefix(idPrefix) && ReminderEntry.from($0.content.userInfo["entry"])?.owner == owner
    }
    center.getPendingNotificationRequests { requests in
      self.center.removePendingNotificationRequests(
        withIdentifiers: requests.filter(matches).map(\.identifier))
      self.center.getDeliveredNotifications { delivered in
        self.center.removeDeliveredNotifications(
          withIdentifiers: delivered.map(\.request).filter(matches).map(\.identifier))
        invoke.resolve()
      }
    }
  }

  @objc public func setForegroundBanner(_ invoke: Invoke) throws {
    foregroundBanner = try invoke.parseArgs(BannerArgs.self).enabled
    invoke.resolve()
  }

  /// 立即发一条不排期的通知：点开把 tap 动作入队交给前端，owner 默认取 key 的前缀
  @objc public func post(_ invoke: Invoke) throws {
    let args = try invoke.parseArgs(PostArgs.self)
    let content = UNMutableNotificationContent()
    content.title = args.title
    content.body = args.body ?? ""
    content.sound = .default
    content.userInfo = [
      "feedbackKey": args.key,
      "feedbackOwner": args.owner ?? String(args.key.split(separator: ":").first ?? ""),
    ]
    center.add(UNNotificationRequest(
      identifier: feedbackPrefix + args.key, content: content, trigger: nil))
    invoke.resolve()
  }

  /// 安卓端实时横幅命令在 iOS 上留空实现，后续接入 Live Activities 时替换
  @objc public func syncPomodoroLive(_ invoke: Invoke) {
    invoke.resolve()
  }

  // MARK: 权限

  private func resolveState(_ invoke: Invoke) {
    center.getNotificationSettings { settings in
      self.center.getPendingNotificationRequests { requests in
        let state: String
        switch settings.authorizationStatus {
        case .notDetermined: state = "prompt"
        case .denied: state = "denied"
        default: state = "granted"
        }
        recordDiagnostic("permissions notifications=\(state) sound=\(settings.soundSetting.rawValue) alert=\(settings.alertSetting.rawValue) pending=\(requests.count)")
        invoke.resolve([
          "notifications": state, "exactAlarm": "granted",
          "pending": requests.filter { $0.identifier.hasPrefix(idPrefix) }.count,
          "diagnostics": takeDiagnostics(),
        ])
      }
    }
  }

  @objc public func permissionState(_ invoke: Invoke) {
    resolveState(invoke)
  }

  @objc public func requestPermission(_ invoke: Invoke) {
    center.requestAuthorization(options: [.alert, .sound, .badge]) { _, _ in
      self.resolveState(invoke)
    }
  }

  @objc public func openSettings(_ invoke: Invoke) {
    DispatchQueue.main.async {
      let target: String
      if #available(iOS 16.0, *) {
        target = UIApplication.openNotificationSettingsURLString
      } else {
        target = UIApplication.openSettingsURLString
      }
      guard let url = URL(string: target) else {
        invoke.reject("无法打开系统设置")
        return
      }
      UIApplication.shared.open(url)
      invoke.resolve()
    }
  }
}

@_cdecl("init_plugin_local_notify")
func initPlugin() -> Plugin {
  LocalNotifyPlugin()
}
