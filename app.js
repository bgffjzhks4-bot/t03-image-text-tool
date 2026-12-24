"use strict";

/*
 * 이미지-텍스트 합성 도구 (T03)
 *
 * 설계 요점
 * - 미리보기와 다운로드 파일을 똑같이 만들기 위해, "출력 해상도 캔버스" 하나를 그대로 화면에 보여 주고(CSS로 축소),
 *   저장할 때도 같은 캔버스를 내보낸다. 좌표는 캔버스 비율(0~1) 기준으로 저장해 화면비가 달라도 기준점이 일치한다.
 * - 글꼴 로딩이 끝난 뒤에 그리고 저장한다(document.fonts.ready). 로딩 전에 저장하면 글자 위치가 어긋날 수 있다.
 * - 업로드 이미지는 캔버스에 다시 그린 뒤 캔버스에서 내보내므로, 원본의 EXIF·위치정보 메타데이터가 결과물에 남지 않는다.
 * - 템플릿은 고유하고 변하지 않는 ID(crypto.randomUUID)로 식별하고, 저장 데이터 기준으로 목록을 다시 그린다.
 * - JSON 가져오기는 전체 검증을 통과했을 때만 저장한다. 실패하면 기존 템플릿을 그대로 둔다.
 */

const FONT_FAMILY = '"Noto Sans KR", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';
const STORAGE_KEY = "t03_templates_v1";

// 화면비별 출력 해상도(가로, 세로). 저장 파일도 이 픽셀 크기로 나온다.
const RATIOS = {
  "1:1": { w: 1080, h: 1080 },
  "4:5": { w: 1080, h: 1350 },
  "9:16": { w: 1080, h: 1920 },
};

// 현재 편집 상태(문구·좌표·색 등). 좌표·크기는 캔버스 비율(0~1)로 저장한다.
const state = {
  ratio: "1:1",
  text: "",
  fontRatio: 0.08, // 글자 높이 = 캔버스 높이 * fontRatio
  color: "#ffffff",
  xRatio: 0.5,
  yRatio: 0.5,
  align: "center",
  image: null, // HTMLImageElement 또는 null
  background: "transparent", // "transparent" | "gradient" | "image"
};

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");

/* ---------- 글꼴 준비 ---------- */
async function ensureFontReady(pxSize) {
  // 지정 크기로 한글 글꼴을 강제로 로드한 뒤, 전체 폰트 준비를 기다린다.
  try {
    if (document.fonts && document.fonts.load) {
      await document.fonts.load(`700 ${Math.max(10, Math.round(pxSize))}px "Noto Sans KR"`);
    }
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  } catch (_) {
    /* 글꼴 로딩 실패 시에도 시스템 기본 글꼴로 계속 진행 */
  }
}

/* ---------- 줄바꿈 처리 ----------
 * 명시적 줄바꿈(\n)을 먼저 적용하고, 각 줄이 maxWidth를 넘으면 단어 단위로 접는다.
 * 공백 없는 아주 긴 문자열은 글자 단위로 쪼개 가장자리를 넘지 않게 한다(대표 결함 수정).
 */
function wrapLines(context, text, maxWidth) {
  const result = [];
  const paragraphs = String(text).split("\n");
  for (const para of paragraphs) {
    if (para === "") { result.push(""); continue; }
    const words = para.split(/(\s+)/); // 공백을 유지하며 분리
    let line = "";
    for (const token of words) {
      const trial = line + token;
      if (context.measureText(trial).width <= maxWidth || line === "") {
        line = trial;
      } else {
        result.push(line.replace(/\s+$/, ""));
        line = token.replace(/^\s+/, "");
      }
      // 한 토큰(공백 없는 긴 문자열)이 혼자서도 폭을 넘으면 글자 단위로 쪼갠다.
      while (context.measureText(line).width > maxWidth && line.length > 1) {
        let cut = line.length - 1;
        while (cut > 1 && context.measureText(line.slice(0, cut)).width > maxWidth) cut--;
        result.push(line.slice(0, cut));
        line = line.slice(cut);
      }
    }
    result.push(line);
  }
  return result;
}

/* ---------- 배경 그리기 ---------- */
function drawBackground(context, w, h) {
  if (state.background === "image" && state.image) {
    // cover 방식: 캔버스를 꽉 채우고 넘치는 부분은 잘라낸다(잘림이 결정적이라 미리보기=저장 일치).
    const img = state.image;
    const scale = Math.max(w / img.width, h / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    context.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
  } else if (state.background === "gradient") {
    const g = context.createLinearGradient(0, 0, w, h);
    g.addColorStop(0, "#3b5bdb");
    g.addColorStop(1, "#845ef7");
    context.fillStyle = g;
    context.fillRect(0, 0, w, h);
  }
  // transparent: 아무것도 그리지 않음(PNG 저장 시 투명 유지)
}

/* ---------- 문구 그리기 ---------- */
function drawText(context, spec, w, h) {
  const text = spec.text || "";
  if (text === "") return; // 빈 문구는 그리지 않는다(정상)
  const pxSize = Math.max(8, Math.round(h * spec.fontRatio));
  context.font = `700 ${pxSize}px ${FONT_FAMILY}`;
  context.fillStyle = spec.color;
  context.textBaseline = "middle";
  context.textAlign = spec.align;

  const margin = w * 0.06;
  const maxWidth = w - margin * 2;
  const lines = wrapLines(context, text, maxWidth);
  const lineHeight = pxSize * 1.25;
  const totalH = lineHeight * lines.length;

  // 정렬 기준 x 좌표
  let x;
  if (spec.align === "left") x = margin;
  else if (spec.align === "right") x = w - margin;
  else x = w * spec.xRatio;

  // 세로 중앙 기준점에서 전체 줄 높이의 절반만큼 위로 올려 시작
  let y = h * spec.yRatio - totalH / 2 + lineHeight / 2;
  for (const line of lines) {
    context.fillText(line, x, y);
    y += lineHeight;
  }
  return { lines, pxSize, totalH, maxWidth };
}

/* ---------- 전체 렌더(미리보기와 저장이 공유) ---------- */
async function render() {
  const { w, h } = RATIOS[state.ratio];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const pxSize = Math.max(8, Math.round(h * state.fontRatio));
  await ensureFontReady(pxSize);

  ctx.clearRect(0, 0, w, h);
  drawBackground(ctx, w, h);
  drawText(ctx, state, w, h);

  $("canvas-info").textContent =
    `출력 크기 ${w}×${h}px · 화면비 ${state.ratio} · 배경 ${bgLabel()}`;
}

function bgLabel() {
  if (state.background === "image") return "업로드 이미지";
  if (state.background === "gradient") return "그라데이션";
  return "투명";
}

/* ---------- 저장(다운로드) ---------- */
async function download(type) {
  await render(); // 글꼴 로딩 완료 후 같은 캔버스를 그려 두고 내보낸다.
  const mime = type === "jpeg" ? "image/jpeg" : "image/png";

  let out = canvas;
  if (type === "jpeg") {
    // JPEG는 투명을 지원하지 않으므로 흰 배경을 깔고 합성한다.
    const tmp = document.createElement("canvas");
    tmp.width = canvas.width;
    tmp.height = canvas.height;
    const tctx = tmp.getContext("2d");
    tctx.fillStyle = "#ffffff";
    tctx.fillRect(0, 0, tmp.width, tmp.height);
    tctx.drawImage(canvas, 0, 0);
    out = tmp;
  }

  out.toBlob((blob) => {
    if (!blob) { setMsg("image-msg", "저장에 실패했습니다. 다시 시도하세요.", "error"); return; }
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `t03-${state.ratio.replace(":", "x")}.${type === "jpeg" ? "jpg" : "png"}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }, mime, type === "jpeg" ? 0.95 : undefined);
}

/* ---------- 이미지 불러오기(형식 검증) ---------- */
function loadImageFile(file) {
  const okTypes = ["image/png", "image/jpeg"];
  const okExt = /\.(png|jpe?g)$/i.test(file.name || "");
  if (!okTypes.includes(file.type) || !okExt) {
    // 지원하지 않는 형식: 거부하고 기존 편집 내용은 그대로 둔다(경고만).
    setMsg("image-msg", `지원하지 않는 형식입니다: ${file.type || "알 수 없음"} · PNG·JPEG만 됩니다. 기존 편집은 그대로입니다.`, "error");
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const img = new Image();
    img.onload = () => {
      state.image = img;
      state.background = "image";
      setMsg("image-msg", `이미지를 불러왔습니다(${img.width}×${img.height}). 저장 시 원본 메타데이터는 포함되지 않습니다.`, "ok");
      render();
    };
    img.onerror = () => setMsg("image-msg", "이미지를 여는 데 실패했습니다. 기존 편집은 그대로입니다.", "error");
    img.src = reader.result;
  };
  reader.onerror = () => setMsg("image-msg", "파일을 읽지 못했습니다. 기존 편집은 그대로입니다.", "error");
  reader.readAsDataURL(file);
}

/* ---------- 메시지 ---------- */
function setMsg(id, text, kind) {
  const el = $(id);
  el.textContent = text;
  el.className = "msg" + (kind ? " " + kind : "");
}

/* ---------- 템플릿 저장소 ---------- */
const TEMPLATE_FIELDS = ["id", "name", "ratio", "text", "fontRatio", "color", "xRatio", "yRatio", "align"];

function loadTemplates() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const data = JSON.parse(raw);
    return Array.isArray(data) ? data.filter(isValidTemplate) : [];
  } catch (_) {
    return [];
  }
}

function saveTemplates(list) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
}

function isValidTemplate(t) {
  if (!t || typeof t !== "object") return false;
  for (const f of TEMPLATE_FIELDS) {
    if (!(f in t)) return false;
  }
  if (!RATIOS[t.ratio]) return false;
  if (typeof t.name !== "string" || typeof t.text !== "string") return false;
  for (const num of ["fontRatio", "xRatio", "yRatio"]) {
    if (typeof t[num] !== "number" || Number.isNaN(t[num])) return false;
  }
  return true;
}

function renderTemplateList() {
  const list = loadTemplates();
  const ul = $("template-list");
  ul.innerHTML = "";
  if (list.length === 0) {
    const li = document.createElement("li");
    li.className = "empty";
    li.textContent = "저장된 템플릿이 없습니다.";
    ul.appendChild(li);
    return;
  }
  for (const t of list) {
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = `${t.name} (${t.ratio})`;
    li.appendChild(name);

    const loadBtn = mini("불러오기", () => applyTemplate(t));
    const editBtn = mini("수정", () => updateTemplate(t.id));
    const delBtn = mini("삭제", () => deleteTemplate(t.id));
    li.append(loadBtn, editBtn, delBtn);
    ul.appendChild(li);
  }
}

function mini(label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "mini";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function currentAsTemplate(name) {
  return {
    id: (crypto.randomUUID ? crypto.randomUUID() : "id-" + Date.now() + "-" + Math.random().toString(16).slice(2)),
    name: name,
    ratio: state.ratio,
    text: state.text,
    fontRatio: state.fontRatio,
    color: state.color,
    xRatio: state.xRatio,
    yRatio: state.yRatio,
    align: state.align,
  };
}

function saveCurrentTemplate() {
  const name = ($("template-name").value || "").trim();
  if (!name) { setMsg("json-msg", "템플릿 이름을 입력하세요.", "error"); return; }
  const list = loadTemplates();
  list.push(currentAsTemplate(name));
  saveTemplates(list);
  $("template-name").value = "";
  renderTemplateList();
  setMsg("json-msg", `템플릿 "${name}"을(를) 저장했습니다.`, "ok");
}

function applyTemplate(t) {
  state.ratio = t.ratio;
  state.text = t.text;
  state.fontRatio = t.fontRatio;
  state.color = t.color;
  state.xRatio = t.xRatio;
  state.yRatio = t.yRatio;
  state.align = t.align;
  syncControlsFromState();
  render();
}

function updateTemplate(id) {
  // 현재 편집 상태로 같은 ID의 템플릿만 덮어쓴다(인덱스가 아니라 고유 ID 기준).
  const list = loadTemplates();
  const idx = list.findIndex((t) => t.id === id);
  if (idx === -1) return;
  const name = list[idx].name;
  list[idx] = { ...currentAsTemplate(name), id }; // ID 유지
  saveTemplates(list);
  renderTemplateList();
  setMsg("json-msg", `템플릿 "${name}"을(를) 현재 설정으로 수정했습니다.`, "ok");
}

function deleteTemplate(id) {
  const list = loadTemplates().filter((t) => t.id !== id);
  saveTemplates(list);
  renderTemplateList();
  setMsg("json-msg", "템플릿을 삭제했습니다.", "ok");
}

/* ---------- JSON 내보내기 / 가져오기 ---------- */
function exportJSON() {
  const data = JSON.stringify(loadTemplates(), null, 2);
  const blob = new Blob([data], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "t03-templates.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function importJSON(file) {
  const before = loadTemplates().length;
  const reader = new FileReader();
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(reader.result); // 구문 오류 → 저장 전에 거부
    } catch (_) {
      setMsg("json-msg", `구문 오류가 있는 JSON입니다. 가져오기를 취소했습니다. 기존 템플릿 ${before}개는 그대로입니다.`, "error");
      return;
    }
    if (!Array.isArray(parsed) || !parsed.every(isValidTemplate)) {
      // 필수 항목 누락 등 → 저장 전에 거부, 기존 유지
      setMsg("json-msg", `필수 항목이 빠졌거나 형식이 올바르지 않습니다. 가져오기를 취소했습니다. 기존 템플릿 ${before}개는 그대로입니다.`, "error");
      return;
    }
    saveTemplates(parsed); // 전체 검증 통과 시에만 저장
    renderTemplateList();
    const after = loadTemplates().length;
    setMsg("json-msg", `JSON을 가져와 템플릿을 복원했습니다. (${before}개 → ${after}개)`, "ok");
  };
  reader.onerror = () => setMsg("json-msg", `파일을 읽지 못했습니다. 기존 템플릿 ${before}개는 그대로입니다.`, "error");
  reader.readAsText(file);
}

/* ---------- 극단 입력 자체검사(12건) ---------- */
async function runTests() {
  const { w, h } = RATIOS["1:1"];
  const test = document.createElement("canvas");
  test.width = w; test.height = h;
  const tctx = test.getContext("2d");
  await ensureFontReady(Math.round(h * 0.08));

  // 검사용 이미지(세로형·가로형·투명) 준비
  const portrait = makeSolid(400, 900, "#884444");
  const landscape = makeSolid(900, 400, "#448844");
  const transparent = null;

  const cases = [
    { id: "T03-C14-1", name: "긴 한글 문구", text: "보안은 사용자와 기기와 세션을 모두 확인하는 데서 시작합니다 ".repeat(4), bg: "gradient" },
    { id: "T03-C14-2", name: "한글·영문 혼합", text: "Zero Trust 보안 Agent 케셰브 v1 preview build", bg: "gradient" },
    { id: "T03-C14-3", name: "줄바꿈 포함", text: "첫째 줄\n둘째 줄\n셋째 줄", bg: "gradient" },
    { id: "T03-C14-4", name: "이모지", text: "보안 점검 완료 ✅🔒🚀 상태 양호 😀", bg: "gradient" },
    { id: "T03-C14-5", name: "빈 문구", text: "", bg: "gradient" },
    { id: "T03-C14-6", name: "공백 없는 긴 문자열", text: "가".repeat(60), bg: "gradient" },
    { id: "T03-C14-7", name: "특수문자", text: "!@#$%^&*()_+-=[]{};':\",.<>/?\\|`~", bg: "gradient" },
    { id: "T03-C14-8", name: "세로형 이미지", text: "세로형 이미지 위의 문구", bg: "image", img: portrait },
    { id: "T03-C14-9", name: "가로형 이미지", text: "가로형 이미지 위의 문구", bg: "image", img: landscape },
    { id: "T03-C14-10", name: "투명 배경", text: "투명 배경 위의 문구", bg: "transparent", img: transparent },
    { id: "T03-C14-11", name: "아주 큰 글자", text: "큰 글자", fontRatio: 0.2, bg: "gradient" },
    { id: "T03-C14-12", name: "아주 작은 글자", text: "작은 글자", fontRatio: 0.02, bg: "gradient" },
  ];

  const rows = [];
  for (const c of cases) {
    let status = "PASS";
    let note = "";
    try {
      tctx.clearRect(0, 0, w, h);
      const prevImg = state.image, prevBg = state.background;
      // 배경
      if (c.bg === "image" && c.img) { drawImageCover(tctx, c.img, w, h); }
      else if (c.bg === "gradient") { const g = tctx.createLinearGradient(0,0,w,h); g.addColorStop(0,"#3b5bdb"); g.addColorStop(1,"#845ef7"); tctx.fillStyle=g; tctx.fillRect(0,0,w,h); }
      // 문구
      const spec = { text: c.text, fontRatio: c.fontRatio || 0.08, color: "#ffffff", xRatio: 0.5, yRatio: 0.5, align: "center" };
      const info = drawText(tctx, spec, w, h);
      // 검증: 줄바꿈된 모든 줄이 가용 폭 안에 들어가는지 확인(가장자리 넘침 없음)
      if (c.text !== "" && info) {
        const pxSize = Math.max(8, Math.round(h * spec.fontRatio));
        tctx.font = `700 ${pxSize}px ${FONT_FAMILY}`;
        const over = info.lines.find((ln) => tctx.measureText(ln).width > info.maxWidth + 1);
        if (over !== undefined) { status = "FAIL"; note = "일부 줄이 가용 폭을 넘음"; }
        else note = `${info.lines.length}줄로 배치됨`;
      } else {
        note = c.text === "" ? "빈 문구: 그리지 않음(정상)" : "렌더 완료";
      }
    } catch (err) {
      status = "FAIL";
      note = "예외: " + (err && err.message ? err.message : String(err));
    }
    rows.push({ id: c.id, name: c.name, status, note });
  }

  // 결과 표 그리기
  const passCount = rows.filter((r) => r.status === "PASS").length;
  let html = `<p class="test-summary">검사 ${rows.length}건 · 통과 ${passCount} / 실패 ${rows.length - passCount}</p>`;
  html += "<table><thead><tr><th>ID</th><th>검사</th><th>결과</th><th>메모</th></tr></thead><tbody>";
  for (const r of rows) {
    html += `<tr><td>${r.id}</td><td>${escapeHtml(r.name)}</td><td class="${r.status === "PASS" ? "pass" : "fail"}">${r.status}</td><td>${escapeHtml(r.note)}</td></tr>`;
  }
  html += "</tbody></table>";
  $("test-result").innerHTML = html;
}

function makeSolid(w, h, color) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const cx = c.getContext("2d");
  cx.fillStyle = color; cx.fillRect(0, 0, w, h);
  const img = new Image();
  img.src = c.toDataURL();
  return img;
}
function drawImageCover(context, img, w, h) {
  const scale = Math.max(w / img.width, h / img.height);
  const dw = img.width * scale, dh = img.height * scale;
  context.drawImage(img, (w - dw) / 2, (h - dh) / 2, dw, dh);
}
function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

/* ---------- 컨트롤 ↔ 상태 동기화 ---------- */
function syncControlsFromState() {
  document.querySelector(`input[name="ratio"][value="${state.ratio}"]`).checked = true;
  $("text-input").value = state.text;
  $("font-size").value = (state.fontRatio * 100).toFixed(1);
  $("text-color").value = state.color;
  $("pos-x").value = Math.round(state.xRatio * 100);
  $("pos-y").value = Math.round(state.yRatio * 100);
  $("text-align").value = state.align;
}

/* ---------- 이벤트 연결 ---------- */
function bind() {
  $("image-input").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) loadImageFile(f);
    e.target.value = "";
  });
  $("make-gradient").addEventListener("click", () => {
    state.background = "gradient"; state.image = null;
    setMsg("image-msg", "그라데이션 배경을 생성했습니다(본인 제작).", "ok");
    render();
  });
  $("make-transparent").addEventListener("click", () => {
    state.background = "transparent"; state.image = null;
    setMsg("image-msg", "투명 배경으로 설정했습니다.", "ok");
    render();
  });

  $("ratio-group").addEventListener("change", (e) => {
    if (e.target.name === "ratio") { state.ratio = e.target.value; render(); }
  });
  $("text-input").addEventListener("input", (e) => { state.text = e.target.value; render(); });
  $("font-size").addEventListener("input", (e) => { state.fontRatio = parseFloat(e.target.value) / 100; render(); });
  $("text-color").addEventListener("input", (e) => { state.color = e.target.value; render(); });
  $("pos-x").addEventListener("input", (e) => { state.xRatio = parseInt(e.target.value, 10) / 100; render(); });
  $("pos-y").addEventListener("input", (e) => { state.yRatio = parseInt(e.target.value, 10) / 100; render(); });
  $("text-align").addEventListener("change", (e) => { state.align = e.target.value; render(); });

  $("download-png").addEventListener("click", () => download("png"));
  $("download-jpeg").addEventListener("click", () => download("jpeg"));

  $("template-save").addEventListener("click", saveCurrentTemplate);
  $("json-export").addEventListener("click", exportJSON);
  $("json-import").addEventListener("change", (e) => {
    const f = e.target.files && e.target.files[0];
    if (f) importJSON(f);
    e.target.value = "";
  });
  $("run-tests").addEventListener("click", runTests);
}

/* ---------- 시작 ---------- */
function init() {
  bind();
  state.background = "gradient"; // 처음엔 본인 제작 그라데이션 배경으로 시작
  state.text = "케셰브 보안 Agent";
  syncControlsFromState();
  renderTemplateList();
  render();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
