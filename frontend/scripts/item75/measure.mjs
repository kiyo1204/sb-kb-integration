// Measurements use CSS client coordinates, never canvas data coordinates.
export async function settle(page, target) {
  return page.evaluate(async (selector) => {
    await document.fonts.ready;
    const start = performance.now();
    const observe = new Set(
      document.querySelectorAll(
        "body,main,header,aside,.concept-canvas,.concept-canvas-viewport,.session-card,.runs-table",
      ),
    );
    observe.add(document.querySelector(selector));
    let callbacks = 0,
      stable = 0,
      frames = 0,
      previous;
    const ro = new ResizeObserver(() => {
      callbacks++;
      stable = 0;
    });
    for (const item of observe) if (item) ro.observe(item);
    try {
      while (performance.now() - start < 3000) {
        await new Promise((resolve) => requestAnimationFrame(resolve));
        frames++;
        const key = JSON.stringify([
          document.documentElement.scrollWidth,
          innerWidth,
          innerHeight,
          ...Array.from(observe, (n) => n?.getBoundingClientRect()),
        ]);
        stable = previous === key ? stable + 1 : 0;
        previous = key;
        if (stable >= 5 && performance.now() - start >= 110) break;
      }
      return {
        stable: stable >= 5,
        callbacks,
        frames,
        elapsedMs: Math.round(performance.now() - start),
      };
    } finally {
      ro.disconnect();
    }
  }, target);
}

export function inspect({ target, longText }) {
  const doc = document.documentElement;
  const describe = (n) =>
    n
      ? n.tagName.toLowerCase() +
        [...n.classList]
          .slice(0, 3)
          .map((s) => "." + s)
          .join("")
      : null;
  const box = (r) =>
    [r.x, r.y, r.width, r.height].map((x) => Math.round(x * 10) / 10);
  const visible = (n) =>
    n.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    n.getClientRects().length;
  const viewport = { x: doc.clientWidth, y: doc.clientHeight };
  const el = document.querySelector(target);
  if (!el) throw Error("Target missing: " + target);
  function record(n) {
    const r = n.getBoundingClientRect(),
      x = r.left + r.width / 2,
      y = r.top + r.height / 2;
    const top = document.elementFromPoint(x, y);
    const corners = [0.2, 0.5, 0.8].flatMap((a) =>
      [0.25, 0.5, 0.75].map((b) =>
        n.contains(
          document.elementFromPoint(r.left + a * r.width, r.top + b * r.height),
        ),
      ),
    );
    let scrollX = null,
      scrollY = null,
      clip = null,
      floating = null;
    for (
      let p = n.parentElement;
      p && p !== document.body;
      p = p.parentElement
    ) {
      const s = getComputedStyle(p),
        b = p.getBoundingClientRect();
      if (/auto|scroll/.test(s.overflowX) && p.scrollWidth > p.clientWidth + 1)
        scrollX ??= describe(p);
      if (
        /auto|scroll/.test(s.overflowY) &&
        p.scrollHeight > p.clientHeight + 1
      )
        scrollY ??= describe(p);
      if (
        (/hidden|clip/.test(s.overflowX) && (x < b.left || x > b.right)) ||
        (/hidden|clip/.test(s.overflowY) && (y < b.top || y > b.bottom))
      )
        clip ??= describe(p);
    }
    if (!n.contains(top))
      for (let p = top; p; p = p.parentElement) {
        if (
          /fixed|sticky/.test(getComputedStyle(p).position) ||
          p.matches("aside,header,nav")
        ) {
          floating = describe(p);
          break;
        }
      }
    return {
      element: describe(n),
      name: (n.getAttribute("aria-label") || n.innerText || n.title || "")
        .trim()
        .slice(0, 40),
      rect: box(r),
      outsideX: r.left < -1 || r.right > viewport.x + 1,
      outsideY: r.top < -1 || r.bottom > viewport.y + 1,
      scrollX,
      scrollY,
      clip,
      floating,
      centerHit: n.contains(top),
      top: describe(top),
      points: corners.filter(Boolean).length,
    };
  }
  const controls = [
    ...document.querySelectorAll(
      "button,a[href],input:not([type=hidden]),select,textarea,[role=button]",
    ),
  ]
    .filter((n) => visible(n) && !n.matches(":disabled,[aria-disabled=true]"))
    .map(record);
  const text = longText && document.querySelector(longText);
  let wrapping = null;
  if (text) {
    const range = document.createRange();
    range.selectNodeContents(text);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0);
    const b = text.getBoundingClientRect();
    wrapping = {
      element: describe(text),
      chars: text.innerText.length,
      lines: new Set(rects.map((r) => Math.round(r.y))).size,
      rect: box(b),
      overflowX: Math.max(0, text.scrollWidth - text.clientWidth),
      overflowY: Math.max(0, text.scrollHeight - text.clientHeight),
      textOutsideBox: rects.some(
        (r) =>
          r.left < b.left - 1 ||
          r.right > b.right + 1 ||
          r.top < b.top - 2 ||
          r.bottom > b.bottom + 2,
      ),
      wrap: getComputedStyle(text).overflowWrap,
      whiteSpace: getComputedStyle(text).whiteSpace,
    };
  }
  const panes = [
    ...document.querySelectorAll(
      "main,aside,header,nav,footer,section,[role=dialog],.concept-canvas-viewport",
    ),
  ]
    .filter(visible)
    .map((n) => ({
      element: describe(n),
      rect: box(n.getBoundingClientRect()),
      position: getComputedStyle(n).position,
      overflow: [getComputedStyle(n).overflowX, getComputedStyle(n).overflowY],
      maxScroll: [
        n.scrollWidth - n.clientWidth,
        n.scrollHeight - n.clientHeight,
      ],
    }));
  return {
    w: innerWidth,
    h: innerHeight,
    dpr: devicePixelRatio,
    scroll: [scrollX, scrollY],
    pageOverflow: Math.max(0, doc.scrollWidth - doc.clientWidth),
    pageScroll: Math.max(0, doc.scrollHeight - doc.clientHeight),
    target: record(el),
    wrapping,
    panes,
    controls,
  };
}

// Tab must be dispatched through Chromium. Do not call the target's focus method.
export async function reach(page, target) {
  const loc = page.locator(target);
  const count = await page
    .locator("button,a[href],input,select,textarea,[tabindex]")
    .count();
  let tab = 0,
    focused = false;
  for (let i = 1; i <= count + 3; i++) {
    await page.keyboard.press("Tab");
    if (await loc.evaluate((n) => n === document.activeElement)) {
      tab = i;
      focused = true;
      break;
    }
  }
  const focusHit = await loc.evaluate((n) => {
    const r = n.getBoundingClientRect();
    return n.contains(
      document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2),
    );
  });
  // Distinguish keyboard scrolling from the fallback centred scroll.
  if (!focusHit)
    await loc.evaluate((n) =>
      n.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      }),
    );
  const settled = await settle(page, target);
  const after = await page.evaluate(inspect, { target });
  const t = after.target;
  const [x, y, w, h] = t.rect;
  const point = [x + w / 2, y + h / 2];
  let pointer = null;
  if (
    point[0] >= 0 &&
    point[0] < after.w &&
    point[1] >= 0 &&
    point[1] < after.h
  ) {
    // Capture a trusted pointer click without invoking navigation, submit or edit handlers.
    await loc.evaluate((n) => {
      globalThis.__item75events = [];
      for (const type of [
        "pointerdown",
        "mousedown",
        "pointerup",
        "mouseup",
        "click",
      ]) {
        window.addEventListener(
          type,
          (e) => {
            globalThis.__item75events.push({
              type,
              hit: n.contains(e.target),
              trusted: e.isTrusted,
              x: e.clientX,
              y: e.clientY,
            });
            e.preventDefault();
            e.stopImmediatePropagation();
          },
          { capture: true, once: true },
        );
      }
    });
    await page.mouse.click(...point);
    pointer = await page.evaluate(() => globalThis.__item75events);
  }
  return {
    focused,
    tab,
    focusHit,
    centredScroll: !focusHit,
    settled,
    target: t,
    scroll: after.scroll,
    pointer,
    clickHit: !!pointer?.some((e) => e.type === "click" && e.trusted && e.hit),
  };
}

// Probe each ordinary control at its own scroll position. A point in the
// scrollable drawing surface is a map measurement, not document overflow.
export async function scanControls() {
  const candidates = [
    ...document.querySelectorAll(
      "button,a[href],input:not([type=hidden]),select,textarea,[role=button]",
    ),
  ].filter(
    (n) =>
      n.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      n.getClientRects().length &&
      !n.matches(":disabled,[aria-disabled=true]"),
  );
  const results = [];
  for (const n of candidates) {
    if (n.closest(".concept-canvas")) continue;
    const describe = (e) =>
      e ? e.tagName.toLowerCase() + "." + [...e.classList].join(".") : null;
    const sample = () => {
      const r = n.getBoundingClientRect();
      const top = document.elementFromPoint(
        r.x + r.width / 2,
        r.y + r.height / 2,
      );
      const hits = [0.15, 0.5, 0.85].flatMap((a) =>
        [0.2, 0.5, 0.8].map((b) =>
          n.contains(
            document.elementFromPoint(r.x + r.width * a, r.y + r.height * b),
          ),
        ),
      );
      let fixed = null;
      if (!n.contains(top))
        for (let p = top; p; p = p.parentElement) {
          if (
            /fixed|sticky/.test(getComputedStyle(p).position) ||
            p.matches("aside,header,nav")
          ) {
            fixed = describe(p);
            break;
          }
        }
      return {
        rect: [r.x, r.y, r.width, r.height],
        points: hits.filter(Boolean).length,
        centre: n.contains(top),
        top: describe(top),
        fixed,
      };
    };
    const start = sample();
    let end = start;
    if (start.points !== 9) {
      n.scrollIntoView({
        block: "center",
        inline: "center",
        behavior: "instant",
      });
      await new Promise((resolve) => requestAnimationFrame(resolve));
      end = sample();
    }
    results.push({
      label: (n.getAttribute("aria-label") || n.innerText || n.title || "")
        .trim()
        .slice(0, 40),
      node: describe(n),
      start,
      end,
    });
  }
  return results;
}
