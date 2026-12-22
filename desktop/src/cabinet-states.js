(function (root) {
  "use strict";

  const PAGES = ["overview", "calibration", "settings", "reader", "update", "advanced"];
  const CALIBRATION_ITEMS = ["field-check", "latency-meter", "auto-cal", "zero-drift"];
  const COMBO_WINDOW_MS = 120;
  const tap = (action, label) => ({ tap: action, label });
  const repeat = (action, label) => ({ ...tap(action, label), repeat: true });
  const hold = (action, label) => ({ hold: action, holdMs: 2500, label });
  const implicit = (action, label) => ({
    implicitHold: action,
    silentMs: 1500,
    holdMs: 3000,
    label,
  });
  const COMBOS = {
    "1+8": implicit("menu.show", "打开主菜单"),
    "2+7": implicit("jelly.open", "全局灵敏度"),
    "4+5": implicit("cabinet.exit", "退出机台全屏"),
  };
  const ZONE_HOLD = implicit("tune.open", "单区微调");
  const pages = {
    8: { ...tap("page.prev", "◀ 上一页"), onRelease: true },
    1: { ...tap("page.next", "下一页 ▶"), onRelease: true },
  };
  const select = (prefix) => ({
    3: tap(prefix + ".next", "下一个 ▶"),
    6: tap(prefix + ".prev", "◀ 上一个"),
  });
  const apply = (prefix) => ({
    4: { tap: prefix + ".applyRam", ...hold("device.saveFlash", "应用 / 长按保存") },
    5: tap(prefix + ".cancel", "取消还原"),
  });
  // Reserve a chord window even where that chord is disabled, so the
  // first of two staggered keys cannot adjust a value or confirm a write.
  const guardedTap = (action, label) => ({ ...tap(action, label), deferMs: COMBO_WINDOW_MS });
  const mainKeys = (prefix, inc, dec) => ({
    ...pages,
    ...select(prefix),
    2: guardedTap(prefix + ".inc", inc),
    7: guardedTap(prefix + ".dec", dec),
    4: guardedTap(prefix + ".confirm", "确认"),
    5: guardedTap(prefix + ".back", "返回 / 取消"),
  });
  const confirm = (prefix) => ({
    4: tap(prefix + ".confirm", "确认"),
    5: tap(prefix + ".cancel", "取消"),
  });

  // page is the parent tile ID. Generic dialogs inherit their caller's tile.
  const STATES = {};
  function define(topView, page, disc, arcMode, keys, options = {}) {
    STATES[topView] = {
      disc,
      arcMode,
      topView,
      page,
      keys,
      allowZoneHold: false,
      allowCombos: [],
      lockAllKeys: false,
      isAdvanced: false,
      ...options,
    };
  }
  define(
    "overview",
    "overview",
    true,
    "hidden",
    {},
    {
      allowZoneHold: true,
      allowCombos: Object.keys(COMBOS),
    },
  );
  define("tune", "overview", true, "overlay", {
    2: repeat("tune.inc", "灵敏度 ＋"),
    7: repeat("tune.dec", "灵敏度 －"),
    3: tap("tune.nextZone", "下一区 ▶"),
    6: tap("tune.prevZone", "◀ 上一区"),
    ...apply("tune"),
  });
  define("jelly", "overview", true, "overlay", {
    2: repeat("jelly.inc", "更灵敏 ＋"),
    7: repeat("jelly.dec", "更稳 －"),
    ...apply("jelly"),
  });
  define(
    "menu",
    null,
    false,
    "normal",
    {
      ...select("menu"),
      4: tap("menu.open", "进入"),
      5: tap("menu.close", "返回概览"),
    },
    { items: PAGES, allowCombos: ["4+5"] },
  );
  define(
    "calibration",
    "calibration",
    false,
    "normal",
    {
      ...pages,
      ...select("calibration"),
      4: guardedTap("calibration.open", "进入"),
      5: guardedTap("calibration.back", "回主菜单"),
    },
    { items: CALIBRATION_ITEMS },
  );
  define("field-check", "calibration", true, "hidden", {
    4: implicit("fieldCheck.finish", "长按完成"),
    5: implicit("fieldCheck.reset", "长按重置"),
  });
  define(
    "latency-meter",
    "calibration",
    true,
    "hidden",
    {
      4: tap("latency.start", "开始"),
      5: tap("latency.close", "关闭"),
    },
    { postLockMs: 800, resultKey: tap("latency.apply", "套用保存") },
  );
  define(
    "zero-drift-options",
    "calibration",
    false,
    "normal",
    {
      ...select("zeroDrift"),
      2: tap("zeroDrift.toggle", "切换勾选"),
      7: tap("zeroDrift.toggle", "切换勾选"),
      ...confirm("zeroDrift"),
    },
    {
      items: ["rebuildBaseline", "writeFlash"],
      dangerKey: hold("zeroDrift.confirm", "长按确认写入 Flash"),
    },
  );
  for (const kind of ["zero-drift", "auto-cal"]) {
    const cancel = tap("gate.cancel", "取消");
    define(
      kind + "-wait",
      "calibration",
      true,
      "hidden",
      { 5: cancel },
      {
        forceKey: tap("gate.force", "按漂移继续"),
      },
    );
    define(kind + "-sampling", "calibration", true, "hidden", { 5: cancel });
    define(
      kind + "-result",
      "calibration",
      true,
      "overlay",
      {
        4: tap("gate.finish", "完成"),
        5: tap("gate.reset", "重置"),
      },
      { postLockMs: 800 },
    );
  }
  for (const name of ["settings", "reader", "update"]) {
    const update = name === "update";
    define(
      name,
      name,
      false,
      "normal",
      mainKeys(name, update ? "下一组" : "增加 / 切组", update ? "上一组" : "减少 / 切组"),
      {
        groups:
          { settings: ["端口与角色", "灯光"], update: ["固件更新", "上位机更新"] }[name] || [],
        dangerKey: hold(
          update ? "update.flash" : "device.saveFlash",
          update ? "长按刷写" : "长按保存",
        ),
      },
    );
  }
  define(
    "advanced-confirm",
    "advanced",
    false,
    "normal",
    {
      4: tap("advanced.enter", "进入高级设置"),
      5: tap("advanced.cancel", "取消返回"),
    },
    { dialog: true },
  );
  define(
    "advanced",
    "advanced",
    false,
    "hidden",
    {
      5: hold("advanced.exit", "长按退出高级"),
    },
    { isAdvanced: true },
  );
  define(
    "sticky-alert",
    "overview",
    true,
    "overlay",
    {
      4: tap("sticky.reset", "进入零漂复位"),
      5: tap("sticky.dismiss", "暂不处理"),
    },
    { dialog: true },
  );
  for (const [name, prefix] of [
    ["dirty-confirm", "dirty"],
    ["com-uac-confirm", "comUac"],
    ["modal-confirm", "modal"],
  ]) {
    const keys = confirm(prefix);
    if (prefix === "dirty") keys[3] = tap("dirty.discard", "不保存继续");
    define(name, null, false, "normal", keys, {
      dialog: true,
      dangerKey: hold(prefix + ".confirm", prefix === "dirty" ? "长按保存" : "长按确认"),
    });
  }
  define(
    "align",
    "overview",
    true,
    "overlay",
    {
      2: repeat("align.grow", "放大 ＋"),
      7: repeat("align.shrink", "缩小 －"),
      3: repeat("align.up", "上移"),
      6: repeat("align.down", "下移"),
      4: tap("align.save", "确认保存"),
      5: tap("align.reset", "恢复默认 / 退出"),
    },
    { storageKey: "portraitAlign.v2" },
  );

  // Resolve once for both the legend and the input engine. A dangerous
  // confirmation replaces the short press entirely.
  function resolve(name, context = {}) {
    if (!Object.hasOwn(STATES, name)) throw new RangeError("Unknown cabinet state: " + name);
    const base = STATES[name];
    const view = { ...base, page: base.page ?? context.page ?? null };
    if (context.uiLock || base.lockAllKeys || (base.resultKey && context.phase === "running"))
      return freeze({
        ...view,
        keys: {},
        lockAllKeys: true,
        allowCombos: [],
        allowZoneHold: false,
      });
    let four;
    if (base.dangerKey && (context.dangerous || context.writeFlash)) four = base.dangerKey;
    if (base.resultKey && context.phase === "result") four = base.resultKey;
    if (base.forceKey && context.stickyWait) four = base.forceKey;
    if (four) view.keys = { ...base.keys, 4: four };
    return freeze(view);
  }
  function freeze(value) {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
      Object.values(value).forEach(freeze);
      Object.freeze(value);
    }
    return value;
  }
  const api = freeze({
    STATES,
    PAGES,
    CALIBRATION_ITEMS,
    COMBOS,
    COMBO_WINDOW_MS,
    ZONE_HOLD,
    resolve,
  });
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ArcDeckCabinetStates = api;
})(typeof window === "undefined" ? globalThis : window);
