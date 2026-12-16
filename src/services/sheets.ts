import { google } from 'googleapis';
import { getGoogleAuthClient } from './google-auth';
import { config } from '../config';

export interface HearingSheetAnswer {
  shopName: string;
  companyName?: string;
  respondentRole?: string;
  timestamp?: string;
  locationArea?: string;
  experienceAndCredentials?: string;
  q1_businessAndCustomers: string;
  q2_originAndStory: string;
  q3_coreValueAndCommitment: string;
  q4_memorableEvents: string;
  q5_dailyMindsetAndAction: string;
  q6_commonInquiriesAndKeyPoint: string;
  raw: Record<string, string>;
}

// テスト・開発用サンプルデータ
export const SAMPLE_HEARING_ANSWERS: Record<string, HearingSheetAnswer> = {
  '株式会社365': {
    shopName: '株式会社365',
    timestamp: '2026/12/13',
    experienceAndCredentials: '代表取締役 祖父江 宗弘',
    q1_businessAndCustomers:
      '「365シリーズ」という、お店や会社の集客を支えるサービスをしています。柱は3つです。Googleマップで見つけてもらう「MEO」、お客様の声を集めて生かす「365ボイス」、検索とAIに選ばれる記事を積み上げる「365Blog」です。',
    q2_originAndStory:
      '地域で長く愛されているお店や会社ほど、良いサービスをしているのに、ネットではなかなか見つけてもらえない。そんな場面を何度も見てきたことがきっかけです。',
    q3_coreValueAndCommitment:
      'ルールを守ること、そして正直であることです。特典と引き換えの口コミや価値を加えないページをAIで大量に作ることを禁止し、一次情報を主にしています。',
    q4_memorableEvents:
      '2026年8月・9月のGoogleのスパムアップデートを受けて、10月15日から記事にAIで作った画像を使うのをやめました。',
    q5_dailyMindsetAndAction:
      'お店に無理をさせないことです。始める前のヒアリングは最小限にして、まず開始し、1か月後のZoomで改めてうかがいます。',
    q6_commonInquiriesAndKeyPoint:
      '365ボイスは「口コミを増やすアプリ」ではありません。お客様の声を、集客と再来店と経営の資産に変える仕組みです。',
    raw: {},
  },
};

/**
 * RFC-4180準拠 CSVパーサー（セル内の改行・ダブルクォートに完全対応）
 */
export function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        row.push(field);
        field = '';
      } else if (ch === '\r' && next === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
        i++;
      } else if (ch === '\n') {
        row.push(field);
        rows.push(row);
        row = [];
        field = '';
      } else {
        field += ch;
      }
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

/**
 * 2次元配列をヘッダー名ベースでマッピング（列位置変更に強い耐障害設計）
 */
function mapRowsToAnswers(rows: any[][]): Map<string, HearingSheetAnswer> {
  const result = new Map<string, HearingSheetAnswer>();
  if (rows.length < 2) return result;

  const headers = rows[0].map((h: any) => String(h || '').trim());
  const findIdx = (pattern: RegExp) => headers.findIndex((h) => pattern.test(h));

  const shopNameIdx = findIdx(/店舗名|登録名|Googleビジネスプロフィール登録名/i);
  const companyIdx = findIdx(/運営会社名|法人名/i);
  const respondentIdx = findIdx(/ご回答者|役職/i);
  const timestampIdx = findIdx(/タイムスタンプ|回答日|日時/i);
  const areaIdx = findIdx(/所在地|市区町村/i);
  const expIdx = findIdx(/経験年数|資格|実績/i);
  const q1Idx = findIdx(/^Q1|どのようなお仕事|どんなお客様/i);
  const q2Idx = findIdx(/^Q2|始めたきっかけ/i);
  const q3Idx = findIdx(/^Q3|大切にしている|こだわり/i);
  const q4Idx = findIdx(/^Q4|印象に残っている|出来事/i);
  const q5Idx = findIdx(/^Q5|心がけている|接客/i);
  const q6Idx = findIdx(/^Q6|よく相談される|知ってほしい/i);

  if (shopNameIdx === -1) {
    throw new Error(
      `スプレッドシートに店舗名を特定できる列が見つかりません。ヘッダー一覧: [${headers.join(', ')}]`
    );
  }

  const latestByShop = new Map<string, { timestamp: string; answer: HearingSheetAnswer }>();

  for (let i = 1; i < rows.length; i++) {
    const row = rows[i];
    const shopName = String(row[shopNameIdx] || '').trim();
    if (!shopName) continue;

    const rawData: Record<string, string> = {};
    headers.forEach((header, idx) => {
      if (header) rawData[header] = String(row[idx] || '').trim();
    });

    const timestamp = timestampIdx !== -1 ? String(row[timestampIdx] || '').trim() : '';

    const parsed: HearingSheetAnswer = {
      shopName,
      companyName: companyIdx !== -1 ? String(row[companyIdx] || '').trim() : '',
      respondentRole: respondentIdx !== -1 ? String(row[respondentIdx] || '').trim() : '',
      timestamp,
      locationArea: areaIdx !== -1 ? String(row[areaIdx] || '').trim() : '',
      experienceAndCredentials: expIdx !== -1 ? String(row[expIdx] || '').trim() : '',
      q1_businessAndCustomers: q1Idx !== -1 ? String(row[q1Idx] || '').trim() : '',
      q2_originAndStory: q2Idx !== -1 ? String(row[q2Idx] || '').trim() : '',
      q3_coreValueAndCommitment: q3Idx !== -1 ? String(row[q3Idx] || '').trim() : '',
      q4_memorableEvents: q4Idx !== -1 ? String(row[q4Idx] || '').trim() : '',
      q5_dailyMindsetAndAction: q5Idx !== -1 ? String(row[q5Idx] || '').trim() : '',
      q6_commonInquiriesAndKeyPoint: q6Idx !== -1 ? String(row[q6Idx] || '').trim() : '',
      raw: rawData,
    };

    const existing = latestByShop.get(shopName);
    if (!existing || !existing.timestamp || (timestamp && new Date(timestamp) >= new Date(existing.timestamp))) {
      latestByShop.set(shopName, { timestamp, answer: parsed });
    }
  }

  for (const [shopName, item] of latestByShop.entries()) {
    result.set(shopName, item.answer);
  }

  return result;
}

/**
 * ヒアリング回答に実質的な記載内容（Q1〜Q6のいずれか）があるか判定
 */
export function hasValidHearingContent(answer: HearingSheetAnswer | null | undefined): boolean {
  if (!answer) return false;
  const fields = [
    answer.q1_businessAndCustomers,
    answer.q2_originAndStory,
    answer.q3_coreValueAndCommitment,
    answer.q4_memorableEvents,
    answer.q5_dailyMindsetAndAction,
    answer.q6_commonInquiriesAndKeyPoint,
  ];
  return fields.some((f) => typeof f === 'string' && f.trim().length > 0);
}

/**
 * DB店舗名とスプレッドシート回答マップを突合（完全一致 ➔ 空白・括弧注記除去フォールバック）
 * ※記載内容が空の行は「未記載（null）」として扱う
 */
export function matchHearingAnswerForShop(
  shopName: string,
  hearingMap: Map<string, HearingSheetAnswer>
): HearingSheetAnswer | null {
  if (!shopName) return null;

  const exact = hearingMap.get(shopName.trim());
  if (exact && hasValidHearingContent(exact)) {
    return exact;
  }

  const normalizeName = (n: string) =>
    n.replace(/[（(][^）)]*[）)]/g, '').replace(/[【】\[\]\s　｜|]/g, '').toLowerCase();
  const cleanShopName = normalizeName(shopName);

  // 1) 正規化完全一致
  for (const [, ans] of hearingMap.entries()) {
    if (normalizeName(ans.shopName) === cleanShopName && hasValidHearingContent(ans)) {
      return ans;
    }
  }

  // 2) 部分一致（例: シート側が「桜歌（店名未入力）」、DB側が「hair's gallery 桜歌（おうか）｜長沢基地」）
  for (const [, ans] of hearingMap.entries()) {
    const cleanSheet = normalizeName(ans.shopName);
    if (
      cleanSheet.length >= 2 &&
      (cleanShopName.includes(cleanSheet) || cleanSheet.includes(cleanShopName)) &&
      hasValidHearingContent(ans)
    ) {
      return ans;
    }
  }

  return null;
}

/**
 * GoogleドライブAPI (CSVエクスポート) を優先してスプレッドシートから最新ヒアリング回答を取得
 * （driveスコープを持つ365VOICEのリフレッシュトークンをそのまま使い回し可能）
 */
export async function fetchHearingAnswersFromSheet(
  spreadsheetId: string = config.google.spreadsheetId
): Promise<Map<string, HearingSheetAnswer>> {
  const result = new Map<string, HearingSheetAnswer>();

  if (!config.google.refreshToken) {
    console.warn('⚠️ GOOGLE_REFRESH_TOKEN未設定のため、サンプルデータを返却します。');
    for (const [name, answer] of Object.entries(SAMPLE_HEARING_ANSWERS)) {
      result.set(name, answer);
    }
    return result;
  }

  const auth = getGoogleAuthClient();

  // 1. Google Drive API経由のCSVエクスポート（既存のdriveスコープで確実に動作）
  try {
    const drive = google.drive({ version: 'v3', auth });
    const exportRes = await drive.files.export(
      {
        fileId: spreadsheetId,
        mimeType: 'text/csv',
      },
      { responseType: 'text' }
    );

    const rows = parseCsvRows(String(exportRes.data || ''));
    const mapped = mapRowsToAnswers(rows);
    console.log(`✅ スプレッドシート読込完了 (Drive CSV Export): ${mapped.size}店舗分の回答を取得しました。`);
    return mapped;
  } catch (driveErr: any) {
    console.warn('⚠️ Drive API経由の読込に失敗。Sheets APIへフォールバックします:', driveErr.message || driveErr);
  }

  // 2. Google Sheets API v4 フォールバック
  try {
    const sheets = google.sheets({ version: 'v4', auth });
    const meta = await sheets.spreadsheets.get({ spreadsheetId });
    const firstSheetName = meta.data.sheets?.[0]?.properties?.title || 'Sheet1';
    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: `${firstSheetName}!A1:Z500`,
    });

    const rows = res.data.values || [];
    const mapped = mapRowsToAnswers(rows);
    console.log(`✅ スプレッドシート読込完了 (Sheets API): ${mapped.size}店舗分の回答を取得しました。`);
    return mapped;
  } catch (sheetsErr: any) {
    console.error('⚠️ Google Sheets API 読込エラー:', sheetsErr.message || sheetsErr);
    for (const [name, answer] of Object.entries(SAMPLE_HEARING_ANSWERS)) {
      result.set(name, answer);
    }
    return result;
  }
}
