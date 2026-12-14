import { google } from 'googleapis';
import { getGoogleAuthClient } from './google-auth';
import { config } from '../config';

export interface RecentGbpPost {
  name: string;
  summary: string;
  createTime: string;
}

export interface PublishGbpPostResult {
  success: boolean;
  postId?: string;
  error?: string;
  isSimulated?: boolean;
}

let cachedAccountPrefix: string | null = null;

/**
 * "locations/123456" 形式のIDを GBP v4 API で必須の "accounts/{accountId}/locations/{locationId}" へ解決
 */
export async function resolveGoogleLocationPath(
  locationIdInput: string | null | undefined
): Promise<string | null> {
  if (!locationIdInput) return null;

  if (locationIdInput.startsWith('accounts/')) {
    return locationIdInput;
  }

  const numMatch = locationIdInput.match(/\d+/);
  if (!numMatch) return null;
  const numericalId = numMatch[0];

  if (cachedAccountPrefix) {
    return `${cachedAccountPrefix}/locations/${numericalId}`;
  }

  const client = getGoogleAuthClient();
  try {
    const mybusiness = google.mybusinessaccountmanagement({
      version: 'v1',
      auth: client,
    });
    const accountsRes = await mybusiness.accounts.list();
    const accounts = accountsRes.data.accounts || [];

    for (const account of accounts) {
      if (account.name) {
        cachedAccountPrefix = account.name;
        return `${account.name}/locations/${numericalId}`;
      }
    }
  } catch (err: any) {
    console.error('❌ GBPアカウントプレフィックスの解決に失敗:', err.message || err);
  }

  return null;
}

/**
 * 対象店舗のGBPから直近1ヶ月分の「最新情報（localPosts）」を取得・要約用テキスト化
 */
export async function fetchRecentGbpPosts(
  locationId: string | null | undefined,
  limit: number = 30
): Promise<{ posts: RecentGbpPost[]; summaryText: string }> {
  if (!locationId || !config.google.refreshToken) {
    return {
      posts: [],
      summaryText: '（直近のGBP投稿データなし、またはローカル検証環境）',
    };
  }

  const resolvedPath = await resolveGoogleLocationPath(locationId);
  if (!resolvedPath) {
    return {
      posts: [],
      summaryText: '（ロケーションパスの解決に失敗したため過去投稿要約をスキップ）',
    };
  }

  const client = getGoogleAuthClient();

  try {
    const res: any = await client.request({
      url: `https://mybusiness.googleapis.com/v4/${resolvedPath}/localPosts?pageSize=${limit}`,
      method: 'GET',
    });

    const items: any[] = res.data?.localPosts || [];
    const oneMonthAgo = new Date();
    oneMonthAgo.setDate(oneMonthAgo.getDate() - 31);

    const recent = items
      .filter((post) => {
        if (!post.createTime) return true;
        const postDate = new Date(post.createTime);
        return postDate >= oneMonthAgo;
      })
      .map((post) => ({
        name: post.name || '',
        summary: (post.summary || '').trim(),
        createTime: post.createTime || '',
      }))
      .filter((p) => p.summary.length > 0);

    if (recent.length === 0) {
      return {
        posts: [],
        summaryText: '（直近1ヶ月の過去投稿はありませんでした）',
      };
    }

    const summaryText = recent
      .slice(0, 5)
      .map((p, idx) => `・投稿${idx + 1} (${p.createTime.slice(0, 10)}): ${p.summary.slice(0, 120)}...`)
      .join('\n');

    return { posts: recent, summaryText };
  } catch (err: any) {
    console.warn(`⚠️ GBP最新情報取得エラー (${resolvedPath}):`, err.message || err);
    return {
      posts: [],
      summaryText: '（API取得制限または通信エラーのため過去投稿要約をスキップ）',
    };
  }
}

/**
 * 毎月25日にGBPへ親ハブ記事を「最新情報」として自動公開
 */
export async function publishGbpLocalPost(
  locationId: string | null | undefined,
  postText: string,
  actionUrl?: string | null,
  isDemo: boolean = false
): Promise<PublishGbpPostResult> {
  if (!locationId) {
    return {
      success: false,
      error: 'google_location_idが設定されていません。',
    };
  }

  if (!config.google.refreshToken || isDemo || locationId.includes('demo')) {
    console.log(`ℹ️ [デモ・検証モード] GBP公開シミュレーション: Location=${locationId}`);
    return {
      success: true,
      postId: `simulated-localPosts-${Date.now()}`,
      isSimulated: true,
    };
  }

  const resolvedPath = await resolveGoogleLocationPath(locationId);
  if (!resolvedPath) {
    return {
      success: false,
      error: `GBPロケーションパスを解決できませんでした (${locationId})`,
    };
  }

  const client = getGoogleAuthClient();

  const callToActionPayload = actionUrl
    ? {
        actionType: 'LEARN_MORE',
        url: actionUrl,
      }
    : undefined;

  let lastError: any = null;

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      console.log(`📡 [GBP親ハブ投稿 試行 ${attempt}/2] Location: ${resolvedPath}`);
      const res: any = await client.request({
        url: `https://mybusiness.googleapis.com/v4/${resolvedPath}/localPosts`,
        method: 'POST',
        data: {
          languageCode: 'ja-JP',
          summary: postText,
          topicType: 'STANDARD',
          ...(callToActionPayload ? { callToAction: callToActionPayload } : {}),
        },
      });

      const createdName = res.data?.name || `localPosts-${Date.now()}`;
      console.log(`✅ GBP親ハブ記事公開成功: ${createdName}`);
      return {
        success: true,
        postId: createdName,
      };
    } catch (err: any) {
      lastError = err;
      console.error(`⚠️ [GBP投稿 試行 ${attempt}/2 失敗]:`, err.message || err);
      if (attempt < 2) {
        await new Promise((r) => setTimeout(r, 2000));
      }
    }
  }

  return {
    success: false,
    error: lastError?.message || String(lastError),
  };
}
