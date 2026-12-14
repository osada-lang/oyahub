import { PrismaClient } from '@prisma/client';
import { fetchHearingAnswersFromSheet, HearingSheetAnswer } from '../services/sheets';
import { fetchRecentGbpPosts } from '../services/gbp';
import { generateHubArticle } from '../services/ai-generator';
import { PromptContext } from '../prompts/standard-prompt';

const prisma = new PrismaClient();

export function getCurrentTargetYearMonth(): string {
  const now = new Date();
  const jstStr = new Intl.DateTimeFormat('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
  }).format(now);

  // 例: "2026/12" -> "2026-12"
  return jstStr.replace(/\//g, '-');
}

export async function generateSingleShopHubPost(
  shopId: string,
  targetYearMonthParam?: string,
  preloadedHearingMap?: Map<string, HearingSheetAnswer>,
  forceRegenerate: boolean = false
) {
  const targetYearMonth = targetYearMonthParam || getCurrentTargetYearMonth();
  const [year, month] = targetYearMonth.split('-');
  const targetMonthStr = `${year}年${parseInt(month, 10)}月`;

  const shop = await prisma.shop.findUnique({
    where: { id: shopId },
    include: { keywords: true },
  });

  if (!shop) {
    throw new Error(`店舗が見つかりません (shopId: ${shopId})`);
  }

  // 既に公開済みの場合は強制フラグがなければスキップ
  const existing = await prisma.hubPost.findUnique({
    where: {
      shop_id_target_year_month: {
        shop_id: shop.id,
        target_year_month: targetYearMonth,
      },
    },
  });

  if (existing && existing.status === 'PUBLISHED' && !forceRegenerate) {
    return { skipped: true, post: existing, reason: 'ALREADY_PUBLISHED' };
  }

  const hearingMap = preloadedHearingMap || (await fetchHearingAnswersFromSheet());

  // 過去のGBP投稿要約を取得
  const gbpData = await fetchRecentGbpPosts(shop.google_location_id);

  // スプシ回答の突合（店舗名でマッチング：完全一致 ➔ スペース・括弧注記除去フォールバック）
  let matchedHearing = hearingMap.get(shop.name.trim()) || null;
  if (!matchedHearing) {
    const normalizeName = (n: string) =>
      n.replace(/[（(][^）)]*[）)]/g, '').replace(/\s+/g, '').toLowerCase();
    const cleanShopName = normalizeName(shop.name);
    for (const [sName, ans] of hearingMap.entries()) {
      if (normalizeName(sName) === cleanShopName) {
        matchedHearing = ans;
        break;
      }
    }
  }

  // メインキーワードのパース
  let mainKeywords: string[] = [];
  try {
    mainKeywords = JSON.parse(shop.keywords?.main_keywords || '[]');
  } catch (e) {
    mainKeywords = shop.keywords?.main_keywords ? [shop.keywords.main_keywords] : [];
  }

  const promptContext: PromptContext = {
    shopName: shop.name,
    fixedFooter: shop.keywords?.fixed_footer,
    customPrompt: shop.keywords?.custom_prompt,
    mainKeywords,
    hearing: matchedHearing,
    recentGbpSummary: gbpData.summaryText,
    targetMonthStr,
  };

  const result = await generateHubArticle(promptContext, shop.is_medical);

  const savedPost = await prisma.hubPost.upsert({
    where: {
      shop_id_target_year_month: {
        shop_id: shop.id,
        target_year_month: targetYearMonth,
      },
    },
    create: {
      shop_id: shop.id,
      target_year_month: targetYearMonth,
      title: result.title || `${targetMonthStr} 親ハブ記事`,
      post_text: result.postText,
      status: 'DRAFT',
      is_medical: shop.is_medical,
      fact_check_passed: result.factCheck.passed,
      fact_check_reason: result.factCheck.reason,
      fact_check_issues: result.factCheck.issues,
      source_summary: {
        hasHearing: !!matchedHearing,
        theme: result.theme || null,
        themeReason: result.themeReason || null,
        primaryInfo: result.primaryInfo || null,
        recentPostsCount: gbpData.posts.length,
        modelUsed: result.modelUsed,
        generatedAt: new Date().toISOString(),
      },
    },
    update: {
      title: result.title || `${targetMonthStr} 親ハブ記事`,
      post_text: result.postText,
      status: 'DRAFT',
      is_medical: shop.is_medical,
      fact_check_passed: result.factCheck.passed,
      fact_check_reason: result.factCheck.reason,
      fact_check_issues: result.factCheck.issues,
      source_summary: {
        hasHearing: !!matchedHearing,
        theme: result.theme || null,
        themeReason: result.themeReason || null,
        primaryInfo: result.primaryInfo || null,
        recentPostsCount: gbpData.posts.length,
        modelUsed: result.modelUsed,
        regeneratedAt: new Date().toISOString(),
      },
      updated_at: new Date(),
    },
  });

  return { skipped: false, post: savedPost, hasHearing: !!matchedHearing };
}

export async function runGenerateDraftsJob(targetYearMonthParam?: string) {
  const targetYearMonth = targetYearMonthParam || getCurrentTargetYearMonth();
  const [year, month] = targetYearMonth.split('-');
  const targetMonthStr = `${year}年${parseInt(month, 10)}月`;

  console.log('=====================================================');
  console.log(`🚀 [毎月23日バッチ] 親ハブ記事 下書き一括生成ジョブ開始`);
  console.log(`📅 対象年月: ${targetYearMonth} (${targetMonthStr})`);
  console.log('=====================================================\n');

  const hearingMap = await fetchHearingAnswersFromSheet();
  console.log(`📥 スプレッドシート回答取得件数: ${hearingMap.size}件\n`);

  const activeShops = await prisma.shop.findMany({
    where: { post_active: true },
    orderBy: { name: 'asc' },
  });
  console.log(`🏢 稼働対象店舗数: ${activeShops.length}件\n`);

  let successCount = 0;
  let skipCount = 0;
  let failCount = 0;

  for (let i = 0; i < activeShops.length; i++) {
    const shop = activeShops[i];
    console.log(`[${i + 1}/${activeShops.length}] 店舗: 「${shop.name}」 (医療YMYL: ${shop.is_medical})`);

    try {
      const res = await generateSingleShopHubPost(shop.id, targetYearMonth, hearingMap, false);
      if (res.skipped) {
        console.log(`   ⏭️ 既に【PUBLISHED（公開済）】のためスキップします。`);
        skipCount++;
      } else {
        console.log(`   ✅ 下書きを保存しました（文字数: ${res.post.post_text.length}字 / ヒアリング: ${res.hasHearing ? 'あり' : 'フォールバック'}）`);
        successCount++;
      }
    } catch (genErr: any) {
      console.error(`   ❌ 生成・保存エラー:`, genErr.message || genErr);
      failCount++;
    }
  }

  console.log('\n=====================================================');
  console.log(`🎉 [毎月23日バッチ] 生成ジョブ完了サマリー:`);
  console.log(`   ・成功（下書き保存）: ${successCount}件`);
  console.log(`   ・スキップ（公開済等）: ${skipCount}件`);
  console.log(`   ・失敗: ${failCount}件`);
  console.log('=====================================================\n');

  return { successCount, skipCount, failCount, total: activeShops.length };
}

if (require.main === module) {
  runGenerateDraftsJob()
    .catch((err) => {
      console.error('❌ バッチ実行全体エラー:', err.message || err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
