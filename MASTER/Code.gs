/**
 * SC Gantt — スタンドアロン GAS（スプレッドシートとは別プロジェクト）
 *
 * ■ スクリプトプロパティ（プロジェクトの設定 → スクリプト プロパティ）
 *   APP_PASSWORD   : 閲覧パスワード（必須）
 *   SPREADSHEET_ID : 参照するスプレッドシートID（必須）例: 17W0x2mFGkw4VF4U4xuRJqHr0mtPLcX0y6f8odfoZ-Zs
 *   SHEET_NAME     : 参照シート名（任意・既定: 工程表）
 *   APP_TITLE      : 画面タイトル（任意・既定: スプレッドシート名）
 *   KPI_SHEET_NAME : KPI目標のシート名（任意・既定: KPIサマリ）
 *
 * ■ ファイル構成
 *   Code.gs / index.html（MASTER/index.html をそのまま「index」という名前で追加）
 *
 * ■ デプロイ
 *   デプロイ → 新しいデプロイ → 種類: ウェブアプリ
 *   次のユーザーとして実行: 自分 / アクセスできるユーザー: 全員（または組織内）
 *   ※ データはパスワード照合後にのみ返す
 */

const DEFAULT_SHEET = '工程表';
const DEFAULT_KPI_SHEET = 'KPIサマリ';   // KPI目標を読むシート（スクリプトプロパティ KPI_SHEET_NAME で変更可）
const HEADER_ROW = 1;
const MAX_FAIL = 10;          // この回数失敗すると一時ロック
const LOCK_SEC = 10 * 60;     // ロック時間（秒）

/* ===== Web アプリ ===== */
function doGet() {
  return HtmlService.createHtmlOutputFromFile('index')
    .setTitle(prop_('APP_TITLE') || 'SC Gantt')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1, viewport-fit=cover');
}

/* 外部ホスティング（GitHub Pages 等）から fetch する場合の入口 */
function doPost(e) {
  let body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (_) {}
  return ContentService.createTextOutput(JSON.stringify(getData(body.password)))
    .setMimeType(ContentService.MimeType.JSON);
}

/* ===== データ取得（google.script.run からも呼ばれる） ===== */
function getData(password) {
  const auth = checkPassword_(password);
  if (!auth.ok) return auth;

  try {
    const id = prop_('SPREADSHEET_ID');
    if (!id) return err_('CONFIG', 'スクリプトプロパティ SPREADSHEET_ID が未設定です');
    const ss = SpreadsheetApp.openById(id);
    const sheetName = prop_('SHEET_NAME') || DEFAULT_SHEET;
    const sh = ss.getSheetByName(sheetName);
    if (!sh) return err_('CONFIG', 'シートが見つかりません: ' + sheetName);

    const lastRow = sh.getLastRow(), lastCol = sh.getLastColumn();
    if (lastRow < HEADER_ROW) return err_('EMPTY', 'データがありません');

    // 表示値で取得（日付は "2026/11/26" 形式、数式は計算結果）
    const values = sh.getRange(HEADER_ROW, 1, lastRow - HEADER_ROW + 1, lastCol).getDisplayValues();
    const headers = values[0].map((h) => String(h).trim());
    const rows = [];
    for (let i = 1; i < values.length; i++) {
      const v = values[i];
      if (v.every((c) => String(c).trim() === '')) continue;   // 空行はスキップ
      const r = { _row: HEADER_ROW + i };
      headers.forEach((h, j) => { if (h) r[h] = String(v[j]).trim(); });
      rows.push(r);
    }

    return {
      ok: true,
      kpiTargets: readKpiTargets_(ss),
      title: prop_('APP_TITLE') || ss.getName(),
      headers: headers.filter(Boolean),
      rows: rows,
      url: ss.getUrl(),
      gid: sh.getSheetId(),
      updatedAt: Utilities.formatDate(new Date(), Session.getScriptTimeZone() || 'Asia/Tokyo', 'yyyy/MM/dd HH:mm'),
    };
  } catch (e) {
    return err_('SERVER', 'データ取得に失敗しました: ' + (e && e.message ? e.message : e));
  }
}

/* ===== KPI目標（KPIサマリ の B列=KPI名 / C列=27年度目標）=====
 * KPI名に含まれる語で判定：①-1→area、②-1→hongyo、②-2→sales（千円）、ユーザー獲得→users、記事掲載→pubs
 * シートが無い・値が空の項目は返さない（画面側の既定値を使う） */
function readKpiTargets_(ss) {
  const out = {};
  try {
    const sh = ss.getSheetByName(prop_('KPI_SHEET_NAME') || DEFAULT_KPI_SHEET);
    if (!sh) return out;
    const v = sh.getRange(1, 2, Math.min(sh.getLastRow(), 30), 2).getValues();   // B:C
    const rules = [['area', /①-1/], ['hongyo', /②-1/], ['sales', /②-2/], ['users', /ユーザー獲得/], ['pubs', /記事掲載/]];
    v.forEach(([name, target]) => {
      const n = String(name || ''), t = Number(target);
      if (target === '' || target === null || isNaN(t)) return;
      rules.forEach(([k, re]) => { if (out[k] == null && re.test(n)) out[k] = t; });
    });
  } catch (e) { /* 読めなくても本体の表示は続ける */ }
  return out;
}

/* ===== 認証 ===== */
function checkPassword_(password) {
  const expected = prop_('APP_PASSWORD');
  if (!expected) return err_('CONFIG', 'スクリプトプロパティ APP_PASSWORD が未設定です');

  const cache = CacheService.getScriptCache();
  if (cache.get('lock')) return err_('LOCKED', '試行回数が多すぎます。しばらくしてから再度お試しください');

  if (safeEqual_(String(password || ''), expected)) {
    cache.remove('fail');
    return { ok: true };
  }
  const fail = Number(cache.get('fail') || 0) + 1;
  if (fail >= MAX_FAIL) {
    cache.put('lock', '1', LOCK_SEC);
    cache.remove('fail');
    return err_('LOCKED', '試行回数が多すぎます。' + Math.round(LOCK_SEC / 60) + '分後に再度お試しください');
  }
  cache.put('fail', String(fail), LOCK_SEC);
  Utilities.sleep(500);   // 総当たり対策の遅延
  return err_('AUTH', 'パスワードが違います');
}

/* 文字列比較（長さ・内容で処理時間が変わりにくいようにする） */
function safeEqual_(a, b) {
  const ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, a, Utilities.Charset.UTF_8);
  const hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, b, Utilities.Charset.UTF_8);
  let diff = 0;
  for (let i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

/* ===== util ===== */
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function err_(code, message) { return { ok: false, error: code, message: message }; }

/* エディタから実行して動作確認（ログに件数とヘッダーを出力） */
function testGetData() {
  const res = getData(prop_('APP_PASSWORD'));
  Logger.log(res.ok ? res.rows.length + ' rows / headers: ' + res.headers.join(', ') : res.error + ': ' + res.message);
}
