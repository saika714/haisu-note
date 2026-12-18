(() => {
  "use strict";

  const STORAGE_KEY = "haisu-note.records.v1";
  const WEATHER_LABELS = {
    sunny: "晴れ",
    cloudy: "曇り",
    drizzle: "小雨",
    rain: "雨",
  };
  const WEATHER_DISTANCE = {
    sunny: { sunny: 0, cloudy: 0.35, drizzle: 0.75, rain: 1 },
    cloudy: { sunny: 0.35, cloudy: 0, drizzle: 0.45, rain: 0.8 },
    drizzle: { sunny: 0.75, cloudy: 0.45, drizzle: 0, rain: 0.35 },
    rain: { sunny: 1, cloudy: 0.8, drizzle: 0.35, rain: 0 },
  };

  const form = document.querySelector("#sales-form");
  const comparisonResult = document.querySelector("#comparison-result");
  const COMPARISON_WINDOW_DAYS = 31;
  const historyList = document.querySelector("#history-list");
  const historyCount = document.querySelector("#history-count");
  const navCount = document.querySelector("#nav-count");
  const improvementList = document.querySelector("#improvement-list");
  const dateInput = document.querySelector("#game-date");
  const methodInput = document.querySelector("#sales-method");
  const editingIdInput = document.querySelector("#editing-id");
  const cancelEditButton = document.querySelector("#cancel-edit");
  const submitLabel = document.querySelector("#submit-label");
  const toast = document.querySelector("#toast");

  let records = mergeHistoricalRecords(loadRecords());
  let toastTimer = null;

  init();

  function init() {
    const today = localDateString(new Date());
    dateInput.max = today;
    dateInput.value = today;
    form.addEventListener("submit", handleSubmit);
    cancelEditButton.addEventListener("click", resetForm);
    historyList.addEventListener("click", handleHistoryAction);

    document.querySelectorAll("[data-view]").forEach((button) => {
      button.addEventListener("click", () => switchView(button.dataset.view));
    });

    saveRecords();
    renderImprovements();
    renderHistory();
    updateCounts();
  }

  function handleSubmit(event) {
    event.preventDefault();
    clearErrors();

    const draft = readForm();
    const errors = validate(draft);
    if (Object.keys(errors).length) {
      showErrors(errors);
      document.querySelector(".field--invalid")?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }

    const editingId = editingIdInput.value || null;
    const duplicate = records.find(
      (item) =>
        item.id !== editingId &&
        item.date === draft.date &&
        item.opponent === draft.opponent,
    );

    let recordId = editingId || createId();
    let createdAt = editingId
      ? records.find((item) => item.id === editingId)?.createdAt || new Date().toISOString()
      : new Date().toISOString();

    if (duplicate) {
      const shouldReplace = window.confirm(
        `${formatDate(duplicate.date, false)}・対${duplicate.opponent}の記録があります。既存の記録を今回の内容で更新しますか？`,
      );
      if (!shouldReplace) return;
      recordId = duplicate.id;
      createdAt = duplicate.createdAt;
    }

    const record = {
      ...draft,
      id: recordId,
      createdAt,
      updatedAt: new Date().toISOString(),
    };

    const candidates = records.filter(
      (item) =>
        item.id !== record.id &&
        item.opponent === record.opponent &&
        item.date <= record.date &&
        !item.excludeFromComparison,
    );
    const matches = rankMatches(record, candidates);
    const existingIndex = records.findIndex((item) => item.id === record.id);
    if (existingIndex >= 0) {
      records[existingIndex] = record;
    } else {
      records.push(record);
    }

    if (!saveRecords()) return;

    renderComparison(record, matches);
    renderImprovements();
    renderHistory();
    updateCounts();
    resetForm({ keepResult: true });
    showToast(existingIndex >= 0 || duplicate ? "記録を更新しました" : "記録を保存しました");
    comparisonResult.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function readForm() {
    const data = new FormData(form);
    return {
      date: String(data.get("date") || ""),
      opponent: String(data.get("opponent") || "").trim(),
      weather: String(data.get("weather") || "sunny"),
      temperature: numberOrNaN(data.get("temperature")),
      attendance: numberOrNaN(data.get("attendance")),
      cups: numberOrNaN(data.get("cups")),
      method: String(data.get("method") || "").trim(),
    };
  }

  function validate(record) {
    const errors = {};
    if (!record.date) {
      errors.date = "試合日を入力してください";
    } else if (record.date > dateInput.max) {
      errors.date = "未来の日付は記録できません";
    }
    if (!record.opponent) {
      errors.opponent = "対戦チームを選んでください";
    }
    if (!Number.isFinite(record.temperature) || record.temperature < -10 || record.temperature > 50) {
      errors.temperature = "−10〜50℃で入力してください";
    }
    if (!Number.isInteger(record.attendance) || record.attendance < 0 || record.attendance > 100000) {
      errors.attendance = "0〜100,000人の整数で入力してください";
    }
    if (!Number.isInteger(record.cups) || record.cups < 0 || record.cups > 999) {
      errors.cups = "0〜999杯の整数で入力してください";
    }
    if (!record.method) {
      errors.method = "今日の販売方法を入力してください";
    }
    return errors;
  }

  function showErrors(errors) {
    Object.entries(errors).forEach(([name, message]) => {
      const error = document.querySelector(`[data-error-for="${name}"]`);
      if (!error) return;
      error.textContent = message;
      error.closest(".field")?.classList.add("field--invalid");
    });
  }

  function clearErrors() {
    document.querySelectorAll(".field__error").forEach((element) => {
      element.textContent = "";
    });
    document.querySelectorAll(".field--invalid").forEach((element) => {
      element.classList.remove("field--invalid");
    });
  }

  function rankMatches(target, candidates) {
    return candidates
      .map((record) => {
        const distance = similarityDistance(target, record);
        const dateGapDays = Math.abs(parseDate(target.date) - parseDate(record.date)) / 86400000;
        return {
          record,
          distance,
          dateGapDays,
        };
      })
      .filter((match) => match.dateGapDays <= COMPARISON_WINDOW_DAYS)
      .sort((a, b) => a.distance - b.distance || b.record.date.localeCompare(a.record.date));
  }

  function similarityDistance(a, b) {
    const attendanceBase = Math.max(a.attendance, b.attendance, 1);
    const attendanceDistance = Math.min(Math.abs(a.attendance - b.attendance) / attendanceBase, 1);
    const temperatureDistance = Math.min(Math.abs(a.temperature - b.temperature) / 12, 1);
    const weatherDistance = WEATHER_DISTANCE[a.weather]?.[b.weather] ?? 1;
    const dateGapDays = Math.abs(parseDate(a.date) - parseDate(b.date)) / 86400000;
    const recencyDistance = Math.min(dateGapDays / 180, 1);

    return (
      attendanceDistance * 0.4 +
      temperatureDistance * 0.25 +
      weatherDistance * 0.15 +
      recencyDistance * 0.2
    );
  }

  function renderComparison(current, matches) {
    comparisonResult.hidden = false;

    if (!matches.length) {
      comparisonResult.innerHTML = `
        <div class="empty-result">
          <div class="empty-result__mark" aria-hidden="true">✓</div>
          <h3>記録を保存しました</h3>
          <p>対${escapeHtml(current.opponent)}で、試合日から1か月以内に比較できる過去記録がありません。</p>
        </div>`;
      return;
    }

    const best = matches[0];
    const base = best.record;
    const cupDifference = current.cups - base.cups;
    const percent = base.cups === 0 ? null : (cupDifference / base.cups) * 100;
    const directionClass = cupDifference > 0 ? "" : cupDifference < 0 ? "delta-block--down" : "delta-block--flat";
    const deltaText = percent === null ? "算出不可" : `${percent > 0 ? "+" : ""}${percent.toFixed(1)}%`;
    const cupWord = cupDifference > 0 ? `${cupDifference}杯増えました` : cupDifference < 0 ? `${Math.abs(cupDifference)}杯減りました` : "同じ杯数でした";
    const difference = methodDifference(current.method, base.method);

    comparisonResult.innerHTML = `
      <div class="comparison__hero">
        <p class="result-kicker">COMPARISON RESULT</p>
        <div class="comparison__hero-row">
          <div>
            <h3>同じ対戦チームの過去記録と比較</h3>
            <p class="comparison__summary">
              対${escapeHtml(current.opponent)}。今回は<strong>${formatNumber(current.cups)}杯</strong>、${formatDate(base.date, false)}は<strong>${formatNumber(base.cups)}杯</strong>。${cupWord}。
            </p>
            <span class="match-badge">比較した日：${formatDate(base.date, false)}</span>
            <p class="comparison-reason">同じ対戦チームで、試合日から1か月以内の記録から、動員数・気温・天気が最も近い日を選びました。</p>
          </div>
          <div class="delta-block ${directionClass}">
            <span class="delta-block__value">${deltaText}</span>
            <span class="delta-block__caption">比較日の杯数に対する増減</span>
          </div>
        </div>
      </div>

      <div class="comparison__body">
        <article class="result-panel">
          <div class="panel-heading">
            <div>
              <h4>条件の違い</h4>
              <p>1か月以内の記録から、動員数・気温・天気を比べて選んでいます</p>
            </div>
          </div>
          <table class="condition-table">
            <thead><tr><th>項目</th><th>今回</th><th>比較日</th></tr></thead>
            <tbody>
              ${conditionRow("試合日", formatDate(current.date, false), formatDate(base.date, false))}
              ${conditionRow("対戦", current.opponent, base.opponent)}
              ${conditionRow("天気", WEATHER_LABELS[current.weather], WEATHER_LABELS[base.weather])}
              ${conditionRow("気温", `${trimDecimal(current.temperature)}℃`, `${trimDecimal(base.temperature)}℃`)}
              ${conditionRow("動員数", `${formatNumber(current.attendance)}人`, `${formatNumber(base.attendance)}人`)}
              ${conditionRow("販売杯数", `${formatNumber(current.cups)}杯`, `${formatNumber(base.cups)}杯`)}
            </tbody>
          </table>
        </article>

        <article class="result-panel">
          <div class="panel-heading">
            <div>
              <h4>販売方法の違い</h4>
              <p>入力した文言を項目ごとに比較しています</p>
            </div>
          </div>
          <div class="method-stack">
            ${diffGroup("今回にだけある記述", difference.added, "added")}
            ${diffGroup("比較日にだけある記述", difference.removed, "removed")}
            ${diffGroup("両日に共通する記述", difference.common, "common")}
          </div>
        </article>

        <article class="result-panel result-panel--full">
          <div class="panel-heading">
            <div>
              <h4>入力した販売方法</h4>
              <p>言い回しが違う場合も確認できるよう、原文を並べています</p>
            </div>
          </div>
          <div class="raw-methods">
            <div class="raw-method"><h5>今回</h5><p>${escapeHtml(current.method)}</p></div>
            <div class="raw-method"><h5>${formatDate(base.date, false)}</h5><p>${escapeHtml(base.method)}</p></div>
          </div>
          <p class="result-note">比較は同じ対戦チームに限定し、動員数・気温・天気に加えて、日付が新しい記録を優先しています。</p>
        </article>
      </div>`;
  }

  function conditionRow(label, current, base) {
    return `<tr><td>${escapeHtml(label)}</td><td class="is-current">${escapeHtml(current)}</td><td>${escapeHtml(base)}</td></tr>`;
  }

  function diffGroup(title, items, type) {
    const content = items.length
      ? `<ul class="diff-list">${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
      : `<p class="empty-diff">該当する記述はありません</p>`;
    return `<section class="diff-group diff-group--${type}"><h5>${escapeHtml(title)}</h5>${content}</section>`;
  }

  function methodDifference(currentText, baseText) {
    const currentItems = splitMethod(currentText);
    const baseItems = splitMethod(baseText);
    const baseMap = new Map(baseItems.map((item) => [normalizeMethod(item), item]));
    const currentMap = new Map(currentItems.map((item) => [normalizeMethod(item), item]));

    return {
      added: currentItems.filter((item) => !baseMap.has(normalizeMethod(item))),
      removed: baseItems.filter((item) => !currentMap.has(normalizeMethod(item))),
      common: currentItems.filter((item) => baseMap.has(normalizeMethod(item))),
    };
  }

  function splitMethod(text) {
    const items = String(text)
      .split(/\r?\n|[。・／/;；]+/)
      .map((item) => item.replace(/^[\s\-—–・●○]+|[\s\-—–・●○]+$/g, "").trim())
      .filter(Boolean);
    return [...new Map(items.map((item) => [normalizeMethod(item), item])).values()];
  }

  function normalizeMethod(text) {
    return String(text)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s、,.，．!！?？「」『』()（）\-—–]/g, "");
  }

  function renderHistory() {
    const sorted = [...records].sort((a, b) => b.date.localeCompare(a.date) || b.updatedAt.localeCompare(a.updatedAt));
    if (!sorted.length) {
      historyList.innerHTML = `
        <div class="empty-history">
          <div class="empty-history__mark" aria-hidden="true">0</div>
          <h3>まだ記録がありません</h3>
          <p>最初の販売データを記録すると、ここに履歴が並びます。2件目から類似日との比較が始まります。</p>
        </div>`;
      return;
    }

    historyList.innerHTML = sorted
      .map(
        (record) => `
          <article class="history-card">
            <div>
              <p class="history-card__date">${formatDate(record.date, true)}</p>
              <div class="history-card__meta">
                <span>対${escapeHtml(record.opponent)}</span>
                <span>${WEATHER_LABELS[record.weather]}</span>
                ${record.excludeFromComparison ? "<span>半額デー・比較対象外</span>" : ""}
              </div>
            </div>
            <div class="history-card__numbers">
              <div class="history-metric history-metric--cups"><span>販売杯数</span><strong>${formatNumber(record.cups)}杯</strong></div>
              <div class="history-metric"><span>気温</span><strong>${trimDecimal(record.temperature)}℃</strong></div>
              <div class="history-metric"><span>動員数</span><strong>${formatCompactNumber(record.attendance)}人</strong></div>
            </div>
            <div class="history-card__actions">
              <button class="button button--small" type="button" data-edit="${record.id}">修正</button>
              <button class="button button--small button--danger" type="button" data-delete="${record.id}">削除</button>
            </div>
          </article>`,
      )
      .join("");
  }

  function handleHistoryAction(event) {
    const editButton = event.target.closest("[data-edit]");
    const deleteButton = event.target.closest("[data-delete]");
    if (editButton) startEditing(editButton.dataset.edit);
    if (deleteButton) deleteRecord(deleteButton.dataset.delete);
  }

  function startEditing(id) {
    const record = records.find((item) => item.id === id);
    if (!record) return;

    editingIdInput.value = record.id;
    dateInput.value = record.date;
    form.elements.opponent.value = record.opponent === "未設定" ? "" : record.opponent;
    setRadio("weather", record.weather);
    form.elements.temperature.value = record.temperature;
    form.elements.attendance.value = record.attendance;
    form.elements.cups.value = record.cups;
    methodInput.value = record.method;
    submitLabel.textContent = "修正して比較する";
    cancelEditButton.hidden = false;
    comparisonResult.hidden = true;
    clearErrors();
    switchView("record");
    form.scrollIntoView({ behavior: "smooth", block: "start" });
    showToast("記録を修正できます");
  }

  function deleteRecord(id) {
    const record = records.find((item) => item.id === id);
    if (!record) return;
    const confirmed = window.confirm(`${formatDate(record.date, false)}の記録を削除しますか？この操作は元に戻せません。`);
    if (!confirmed) return;

    records = records.filter((item) => item.id !== id);
    if (!saveRecords()) return;
    if (editingIdInput.value === id) resetForm();
    comparisonResult.hidden = true;
    renderHistory();
    renderImprovements();
    updateCounts();
    showToast("記録を削除しました");
  }

  function resetForm(options = {}) {
    form.reset();
    editingIdInput.value = "";
    dateInput.value = localDateString(new Date());
    submitLabel.textContent = "記録して比較する";
    cancelEditButton.hidden = true;
    if (!options.keepResult) comparisonResult.hidden = true;
    clearErrors();
  }

  function switchView(viewName) {
    const isHistory = viewName === "history";
    document.querySelector("#record-view").hidden = isHistory;
    document.querySelector("#history-view").hidden = !isHistory;
    document.querySelectorAll("[data-view]").forEach((button) => {
      button.classList.toggle("bottom-nav__item--active", button.dataset.view === viewName);
    });
    if (isHistory) renderHistory();
    window.scrollTo({ top: document.querySelector("main").offsetTop, behavior: "smooth" });
  }

  function updateCounts() {
    const count = records.length;
    historyCount.textContent = `${count}件`;
    navCount.textContent = String(count);
    navCount.hidden = count === 0;
  }

  function renderImprovements() {
    const usable = records
      .filter((record) => !record.excludeFromComparison && record.attendance > 0)
      .sort((a, b) => a.date.localeCompare(b.date));

    const improvements = usable
      .map((current) => {
        const candidates = usable.filter(
          (record) => record.opponent === current.opponent && record.date < current.date,
        );
        const best = rankMatches(current, candidates)[0];
        if (!best || best.record.cups <= 0 || current.cups <= best.record.cups) return null;

        const percent = ((current.cups - best.record.cups) / best.record.cups) * 100;
        const added = methodDifference(current.method, best.record.method).added.filter(
          (item) => !item.includes("比較対象外") && !item.includes("半額デー"),
        );
        const action = added.slice(0, 2).join("・") || splitMethod(current.method).slice(0, 2).join("・") || "販売方法の記録なし";
        return { current, base: best.record, percent, action };
      })
      .filter(Boolean)
      .sort((a, b) => b.current.date.localeCompare(a.current.date))
      .slice(0, 8);

    if (!improvements.length) {
      improvementList.innerHTML = '<li class="improvement-list__empty">比較できる記録が増えると、ここに表示されます。</li>';
      return;
    }

    improvementList.innerHTML = improvements
      .map(
        ({ current, base, percent, action }) => `
          <li>
            <div><strong>+${percent.toFixed(1)}%</strong>　${formatDate(current.date, false)}・対${escapeHtml(current.opponent)}</div>
            <div class="improvement-list__meta">${formatDate(base.date, false)}の${formatNumber(base.cups)}杯 → ${formatNumber(current.cups)}杯</div>
            <p class="improvement-list__action">${escapeHtml(action)}</p>
          </li>`,
      )
      .join("");
  }

  function loadRecords() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed
        .filter(isValidStoredRecord)
        .map((record) => ({ ...record, opponent: record.opponent || "未設定" }));
    } catch (error) {
      console.warn("保存データを読み込めませんでした", error);
      return [];
    }
  }

  function mergeHistoricalRecords(storedRecords) {
    const seeds = Array.isArray(window.HISTORICAL_RECORDS) ? window.HISTORICAL_RECORDS : [];
    if (!seeds.length) return storedRecords;

    const merged = [...storedRecords];
    const existingDates = new Set(storedRecords.map((record) => record.date));
    seeds.forEach((seed) => {
      if (!existingDates.has(seed.date) && isValidStoredRecord(seed)) {
        merged.push(seed);
        existingDates.add(seed.date);
      }
    });
    return merged;
  }

  function isValidStoredRecord(record) {
    return Boolean(
      record &&
        typeof record.id === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(record.date) &&
        Number.isFinite(Number(record.temperature)) &&
        Number.isFinite(Number(record.attendance)) &&
        Number.isFinite(Number(record.cups)) &&
        typeof record.method === "string",
    );
  }

  function saveRecords() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
      return true;
    } catch (error) {
      console.error("保存に失敗しました", error);
      showToast("保存できませんでした。ブラウザの容量をご確認ください");
      return false;
    }
  }

  function showToast(message) {
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add("toast--show");
    toastTimer = window.setTimeout(() => toast.classList.remove("toast--show"), 2400);
  }

  function setRadio(name, value) {
    const input = form.querySelector(`input[name="${name}"][value="${CSS.escape(String(value))}"]`);
    if (input) input.checked = true;
  }

  function numberOrNaN(value) {
    if (value === null || String(value).trim() === "") return Number.NaN;
    return Number(value);
  }

  function dayOfYear(dateString) {
    const [year, month, day] = dateString.split("-").map(Number);
    const start = Date.UTC(year, 0, 0);
    return Math.floor((Date.UTC(year, month - 1, day) - start) / 86400000);
  }

  function parseDate(dateString) {
    return Date.parse(`${dateString}T00:00:00Z`);
  }

  function formatDate(dateString, includeWeekday = false) {
    const [year, month, day] = dateString.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (!includeWeekday) return `${month}月${day}日`;
    const weekday = new Intl.DateTimeFormat("ja-JP", { weekday: "short", timeZone: "UTC" }).format(date);
    return `${year}年${month}月${day}日（${weekday}）`;
  }

  function localDateString(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }

  function formatNumber(value) {
    return new Intl.NumberFormat("ja-JP").format(value);
  }

  function formatCompactNumber(value) {
    if (value >= 10000) return `${(value / 10000).toFixed(value % 10000 === 0 ? 0 : 1)}万`;
    return formatNumber(value);
  }

  function trimDecimal(value) {
    return Number(value).toLocaleString("ja-JP", { maximumFractionDigits: 1 });
  }

  function createId() {
    return typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `record-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }
})();

