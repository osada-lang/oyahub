import express, { Request, Response } from 'express';
import cors from 'cors';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import {
  getCurrentTargetYearMonth,
  generateSingleShopHubPost,
  runGenerateDraftsJob,
} from './jobs/01-generate-drafts';
import { runPublishPostsJob } from './jobs/02-publish-posts';
import { publishGbpLocalPost } from './services/gbp';
import {
  fetchHearingAnswersFromSheet,
  matchHearingAnswerForShop,
} from './services/sheets';
import {
  requireAdminAuth,
  verifyAdminCredentials,
  setAdminSessionCookie,
  clearAdminSessionCookie,
  getAuthenticatedAdmin,
  getAdminId,
  getAdminPassword,
} from './middleware/auth';

const app = express();
const prisma = new PrismaClient();
const port = process.env.PORT || 3000;

app.set('trust proxy', 1);
app.use(cors({ origin: true, credentials: true }));
app.use(express.json());

// 静的ファイル配信（public/index.html 等）
const publicDir = path.join(__dirname, '../public');
app.use(express.static(publicDir));

// 1. ヘルスチェック（Render死活監視用 - 機密情報は一切含まない）
app.get('/health', (req: Request, res: Response) => {
  res.status(200).send('OK');
});

// 2. 認証API（ID + パスワード）
app.get('/api/auth/me', (req: Request, res: Response) => {
  const configured = Boolean(getAdminId() && getAdminPassword());
  const auth = getAuthenticatedAdmin(req);
  res.json({
    configured,
    authenticated: auth.authenticated,
    adminId: auth.authenticated ? auth.adminId : null,
  });
});

app.post('/api/auth/login', (req: Request, res: Response) => {
  if (!getAdminId() || !getAdminPassword()) {
    return res.status(503).json({
      error: 'サーバー側で ADMIN_ID / ADMIN_PASSWORD が設定されていません。',
    });
  }

  const adminId = String(req.body?.adminId || '');
  const password = String(req.body?.password || '');

  if (!verifyAdminCredentials(adminId, password)) {
    return res.status(401).json({ error: 'ログインIDまたはパスワードが正しくありません。' });
  }

  setAdminSessionCookie(req, res, adminId.trim());
  return res.json({ success: true, adminId: adminId.trim() });
});

app.post('/api/auth/logout', (req: Request, res: Response) => {
  clearAdminSessionCookie(res);
  return res.json({ success: true });
});

// Cron用セキュリティ検証ミドルウェア（Bearer CRON_SECRET）
function authenticateCronRequest(req: Request, res: Response, next: () => void) {
  const cronSecret = process.env.CRON_SECRET;
  const authHeader = req.headers.authorization;

  if (!cronSecret) {
    console.error('❌ サーバー側でCRON_SECRETが設定されていません。');
    return res.status(500).json({ error: 'CRON_SECRET is not configured on server' });
  }

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authorization header with Bearer token is required' });
  }

  const token = authHeader.split(' ')[1];
  if (token !== cronSecret) {
    return res.status(403).json({ error: 'Invalid authentication token' });
  }

  next();
}

// 3. Cron専用トリガーエンドポイント
app.post('/api/cron/generate-drafts', authenticateCronRequest, async (req: Request, res: Response) => {
  const targetYearMonth = req.body?.targetYearMonth as string | undefined;

  console.log('📡 [セキュアCronリクエスト受信] 親ハブ記事 下書き一括生成を起動します...');

  runGenerateDraftsJob(targetYearMonth)
    .then(() => console.log('✅ 下書き一括生成ジョブが正常に完了しました。'))
    .catch((err) => console.error('❌ 下書き一括生成ジョブでエラーが発生しました:', err.message || err));

  res.json({
    success: true,
    message: '親ハブ記事下書き生成ジョブをバックグラウンドで起動しました。',
    targetYearMonth: targetYearMonth || 'current',
  });
});

app.post('/api/cron/publish-posts', authenticateCronRequest, async (req: Request, res: Response) => {
  const targetYearMonth = req.body?.targetYearMonth as string | undefined;

  console.log('📡 [セキュアCronリクエスト受信] 親ハブ記事 GBP自動公開を起動します...');

  runPublishPostsJob(targetYearMonth)
    .then(() => console.log('✅ 親ハブ記事 自動公開ジョブが正常に完了しました。'))
    .catch((err) => console.error('❌ 親ハブ記事 自動公開ジョブでエラーが発生しました:', err.message || err));

  res.json({
    success: true,
    message: '親ハブ記事 自動公開ジョブをバックグラウンドで起動しました。',
    targetYearMonth: targetYearMonth || 'current',
  });
});

// 4. 【ログイン保護】契約店舗・代理店＋親ハブ記事一覧API（365VOICE完全準拠）
app.get('/api/shops-with-hub', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const targetYearMonth = (req.query.month as string) || getCurrentTargetYearMonth();

    // Store / Agency テーブルからプラン種別と代理店名を取得
    const storeModeMap = new Map<string, string>();
    const storeAgencyMap = new Map<string, string>();
    try {
      const stores: any[] = await prisma.$queryRawUnsafe(`
        SELECT s."voiceShopId", s."surveyFlowMode", a.name as "agencyName"
        FROM "Store" s
        LEFT JOIN "Agency" a ON s."agencyId" = a.id
        WHERE s."voiceShopId" IS NOT NULL
      `);
      for (const st of stores) {
        if (st.voiceShopId) {
          storeModeMap.set(st.voiceShopId, st.surveyFlowMode);
          if (st.agencyName) {
            storeAgencyMap.set(st.voiceShopId, st.agencyName);
          }
        }
      }
    } catch (e: any) {
      console.warn('⚠️ Store/Agency情報取得スキップ:', e.message || e);
    }

    const [ownerShops, agencyShops, hubPosts, hearingMap] = await Promise.all([
      prisma.shop.findMany({
        where: { role: 'OWNER' },
        select: {
          id: true,
          name: true,
          email: true,
          agency_name: true,
          google_location_id: true,
          post_active: true,
          is_medical: true,
          post_start_date: true,
          keywords: {
            select: {
              gbp_action_url: true,
              fixed_footer: true,
            },
          },
        },
        orderBy: { name: 'asc' },
      }),
      prisma.shop.findMany({
        where: { role: 'AGENCY' },
        select: { id: true, name: true },
        orderBy: { name: 'asc' },
      }),
      prisma.hubPost.findMany({
        where: { target_year_month: targetYearMonth },
      }),
      fetchHearingAnswersFromSheet().catch((e) => {
        console.warn('⚠️ 一覧取得時のスプシ読込スキップ:', e.message || e);
        return new Map();
      }),
    ]);

    const hubPostByShopId = new Map(hubPosts.map((hp) => [hp.shop_id, hp]));

    const enrichedShops = ownerShops.map((shop) => {
      const mode = storeModeMap.get(shop.id);
      const planType = mode === 'SIMPLE' ? 'LITE' : 'VOICE';
      const liveAgency = storeAgencyMap.get(shop.id);
      const matchedHearing = matchHearingAnswerForShop(shop.name, hearingMap);
      return {
        ...shop,
        agency_name: shop.agency_name || liveAgency || null,
        planType,
        hasHearing: Boolean(matchedHearing),
        hearingTimestamp: matchedHearing?.timestamp || null,
        hubPost: hubPostByShopId.get(shop.id) || null,
      };
    });

    res.json({
      targetYearMonth,
      shops: enrichedShops,
      agencies: agencyShops,
    });
  } catch (err: any) {
    console.error('❌ /api/shops-with-hub エラー:', err.message || err);
    res.status(500).json({ error: err.message || 'データ取得に失敗しました。' });
  }
});

// 5. 【ログイン保護】下書き一覧取得API
app.get('/api/drafts', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const targetMonth = req.query.month as string | undefined;
    const whereClause: any = {};
    if (targetMonth) {
      whereClause.target_year_month = targetMonth;
    }

    const posts = await prisma.hubPost.findMany({
      where: whereClause,
      include: {
        shop: {
          select: {
            id: true,
            name: true,
            is_medical: true,
            google_location_id: true,
          },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    res.json({ count: posts.length, posts });
  } catch (err: any) {
    res.status(500).json({ error: err.message || err });
  }
});

// 6. 【ログイン保護】下書き修正・承認ステータス更新API
app.patch('/api/drafts/:id', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const { postText, title, status } = req.body;

    const allowedStatuses = ['DRAFT', 'APPROVED', 'SKIPPED'];
    if (status !== undefined && !allowedStatuses.includes(status)) {
      return res.status(400).json({ error: '無効なステータスです。' });
    }

    const updated = await prisma.hubPost.update({
      where: { id: String(id) },
      data: {
        ...(postText !== undefined ? { post_text: String(postText) } : {}),
        ...(title !== undefined ? { title: String(title) } : {}),
        ...(status !== undefined ? { status } : {}),
        updated_at: new Date(),
      },
    });

    res.json({ success: true, post: updated });
  } catch (err: any) {
    res.status(500).json({ error: err.message || err });
  }
});

// 7. 【ログイン保護】1店舗単位での即時AI生成・再生成API（ヒアリング未記載時は生成不可）
app.post('/api/drafts/regenerate/:shopId', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const shopId = Array.isArray(req.params.shopId) ? req.params.shopId[0] : req.params.shopId;
    const targetYearMonth = (req.body?.targetYearMonth as string) || getCurrentTargetYearMonth();

    const result = await generateSingleShopHubPost(String(shopId), targetYearMonth, undefined, true, true);
    res.json({
      success: true,
      post: result.post,
      hasHearing: result.hasHearing,
    });
  } catch (err: any) {
    console.error('❌ 単体AI再生成エラー:', err.message || err);
    const status = String(err.message || '').includes('ヒアリングシートが未記載') ? 400 : 500;
    res.status(status).json({ error: err.message || 'AI生成に失敗しました。' });
  }
});

// 8. 【ログイン保護】1店舗限定で今すぐGBPへテスト公開するAPI（最新情報自動投稿がONの店舗のみ）
app.post('/api/drafts/:id/publish', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
    const hubPost = await prisma.hubPost.findUnique({
      where: { id: String(id) },
      include: {
        shop: {
          include: { keywords: true },
        },
      },
    });

    if (!hubPost) {
      return res.status(404).json({ error: '親ハブ記事が見つかりません。' });
    }

    const shop = hubPost.shop;
    if (!shop.post_active) {
      return res.status(400).json({
        error: `「${shop.name}」は最新情報自動投稿（毎日投稿）がOFFのため、親ハブ記事の投稿対象外です。`,
      });
    }
    const result = await publishGbpLocalPost(
      shop.google_location_id,
      hubPost.post_text,
      shop.keywords?.gbp_action_url,
      false
    );

    if (!result.success) {
      await prisma.hubPost.update({
        where: { id: hubPost.id },
        data: {
          status: 'FAILED',
          error_message: result.error || 'GBP公開エラー',
          updated_at: new Date(),
        },
      });
      return res.status(500).json({ error: result.error || 'GBP公開に失敗しました。' });
    }

    const updated = await prisma.hubPost.update({
      where: { id: hubPost.id },
      data: {
        status: 'PUBLISHED',
        published_at: new Date(),
        gbp_post_id: result.postId || null,
        error_message: null,
        updated_at: new Date(),
      },
    });

    res.json({ success: true, post: updated });
  } catch (err: any) {
    console.error('❌ 単体GBP公開エラー:', err.message || err);
    res.status(500).json({ error: err.message || 'GBP公開に失敗しました。' });
  }
});

// 9. 【ログイン保護】管理画面からの一括生成トリガー
app.post('/api/admin/trigger-generate', requireAdminAuth, async (req: Request, res: Response) => {
  const targetYearMonth = (req.body?.targetYearMonth as string) || getCurrentTargetYearMonth();

  runGenerateDraftsJob(targetYearMonth)
    .then(() => console.log('✅ 管理画面経由の一括生成が完了しました。'))
    .catch((err) => console.error('❌ 管理画面経由の一括生成エラー:', err.message || err));

  res.json({
    success: true,
    message: `${targetYearMonth} の下書き一括生成をバックグラウンドで開始しました。十数秒後に画面を再読み込みしてください。`,
  });
});

// フォールバックで index.html を返却（GETリクエストのみ）
app.use((req: Request, res: Response, next) => {
  if (req.method === 'GET' && !req.path.startsWith('/api/')) {
    return res.sendFile(path.join(publicDir, 'index.html'));
  }
  next();
});

app.listen(port, () => {
  console.log(`🚀 365VOICE 親ハブ記事システムがポート ${port} で起動しました。`);
});
