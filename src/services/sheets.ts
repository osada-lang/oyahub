import { google } from 'googleapis';
import { getGoogleAuthClient } from './google-auth';
import { config } from '../config';

export interface HearingSheetAnswer {
  shopName: string;
  timestamp?: string;
  q1_businessAndCustomers: string;
  q2_originAndStory: string;
  q3_coreValueAndCommitment: string;
  q4_memorableEvents: string;
  q5_dailyMindsetAndAction: string;
  q6_commonInquiriesAndKeyPoint: string;
  raw: Record<string, string>;
}

// テスト・開発用サンプルデータ（先方から共有された一次情報）
export const SAMPLE_HEARING_ANSWERS: Record<string, HearingSheetAnswer> = {
  '株式会社365': {
    shopName: '株式会社365',
    timestamp: '2026/12/13',
    q1_businessAndCustomers:
      '「365シリーズ」という、お店や会社の集客を支えるサービスをしています。柱は3つです。Googleマップで見つけてもらう「MEO」、お客様の声を集めて生かす「365ボイス」、検索とAIに選ばれる記事を積み上げる「365Blog」です。どれも単体で申し込めます。お客様は、飲食店・美容・医療・士業などの来店型のお店と、地域の中小企業が多いです。',
    q2_originAndStory:
      '地域で長く愛されているお店や会社ほど、良いサービスをしているのに、ネットではなかなか見つけてもらえない。そんな場面を何度も見てきたことがきっかけです。お客様の声や日々の工夫を、正しく、続けられる形で届ければ、もっと選ばれるはずだと考えました。「365日、お店の集客を支える」という思いを込めて、365シリーズを始めました。',
    q3_coreValueAndCommitment:
      'ルールを守ること、そして正直であることです。Googleは、特典と引き換えの口コミや、価値を加えないページをAIで大量に作ることを禁止しています。だから365では、口コミの依頼と特典を切り離し、AIはヒントにとどめて、お客様ご本人の言葉や一次情報を主にしています。レポートも煽らずに書きます。数字が下がった月も隠さず、理由と次の手を添えてお伝えします。',
    q4_memorableEvents:
      '2026年8月・9月のGoogleのスパムアップデートを受けて、10月15日から記事にAIで作った画像を使うのをやめました。記事は文章と、お客様からいただいた実際の写真だけにしています。Googleの方針に合わせて、すぐに運用を変えることを大事にしています。',
    q5_dailyMindsetAndAction:
      'お店に無理をさせないことです。始める前のヒアリングは最小限にして、まず開始します。足りない情報は、開始から1か月後のZoomで改めてうかがいます。評価がたまってきたら、よく読まれている記事の手直しやキーワードの見直しを、お客様と相談しながら一緒に進めます。',
    q6_commonInquiriesAndKeyPoint:
      '365ボイスは「口コミを増やすアプリ」ではありません。お客様の声を、集客と再来店と経営の資産に変える仕組みです。お店の本当の課題は、新しいお客様の不足より、リピートの不足だと考えています。また、ブログやGoogleの情報がAI検索（AIによる概要・ChatGPTなど）に引用されるようにする「LLMO」を、すべてのサービスの共通の狙いにしています。',
    raw: {},
  },
};

/**
 * Googleスプレッドシートから最新のヒアリング回答行を取得
 * ヘッダー名による動的マッピングで、列の並び順変更にも耐える耐障害設計
 */
export async function fetchHearingAnswersFromSheet(
  spreadsheetId: string = config.google.spreadsheetId,
  sheetRange: string = 'A1:Z500'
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
  const sheets = google.sheets({ version: 'v4', auth });

  try {
    const meta = await sheets.spreadsheets.get({ spreadsheetId });
    const firstSheetName = meta.data.sheets?.[0]?.properties?.title || 'Sheet1';
    const targetRange = `${firstSheetName}!${sheetRange}`;

    const res = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range: targetRange,
    });

    const rows = res.data.values || [];
    if (rows.length < 2) {
      console.warn('⚠️ スプレッドシートのデータ行が空です。');
      return result;
    }

    const headers = rows[0].map((h: any) => String(h || '').trim());

    const findIndexByPattern = (pattern: RegExp) =>
      headers.findIndex((h) => pattern.test(h));

    const shopNameIdx = findIndexByPattern(/店舗名|登録名|Googleビジネスプロフィール/i);
    const timestampIdx = findIndexByPattern(/タイムスタンプ|回答日|日時/i);
    const q1Idx = findIndexByPattern(/どのようなお仕事|どんなお客様|事業内容|Q1/i);
    const q2Idx = findIndexByPattern(/始めたきっかけ|原点|Q2/i);
    const q3Idx = findIndexByPattern(/大切にしている|こだわり|理念|Q3/i);
    const q4Idx = findIndexByPattern(/印象に残っている|出来事|実績|Q4/i);
    const q5Idx = findIndexByPattern(/心がけている|接客|行動|Q5/i);
    const q6Idx = findIndexByPattern(/よく相談される|知ってほしい|Q6/i);

    if (shopNameIdx === -1) {
      throw new Error(`スプレッドシートに店舗名を特定できる列（「店舗名」または「Googleビジネスプロフィール登録名」）が見つかりません。ヘッダー一覧: [${headers.join(', ')}]`);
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
        timestamp,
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

    console.log(`✅ スプレッドシート読込完了: ${result.size}店舗分の回答を取得しました。`);
    return result;
  } catch (err: any) {
    console.error('⚠️ Google Sheets API 読込エラー:', err.message || err);
    console.log('ℹ️ サンプルデータで代替します。');
    for (const [name, answer] of Object.entries(SAMPLE_HEARING_ANSWERS)) {
      result.set(name, answer);
    }
    return result;
  }
}
