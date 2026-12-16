import { PrismaClient } from '@prisma/client';
import {
  fetchHearingAnswersFromSheet,
  HearingSheetAnswer,
  matchHearingAnswerForShop,
} from '../services/sheets';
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
  forceRegenerate: boolean = false,
  throwIfNoHearing: boolean = false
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
    return { skipped: true, post: existing, reason: 'ALREADY_PUBLISHED' as const };
  }

  const hearingMap = preloadedHearingMap || (await fetchHearingAnswersFromSheet());

  // スプシ回答の突合（未記載店舗では記事生成不可）
  const matchedHearing = matchHearingAnswerForShop(shop.name, hearingMap);

  if (!matchedHearing) {
    if (throwIfNoHearing) {
      throw new Error(
        `「${shop.name}」のヒアリングシートが未記載のため、親ハブ記事を生成できません。先にスプレッドシートへ回答をご記入ください。`
      );
    }
    return { skipped: true, post: existing || null, reason: 'NO_HEARING_SHEET' as const };
  }

  // 過去のGBP投稿要約を取得
  const gbpData = await fetchRecentGbpPosts(shop.google_location_id);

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
        hasHearing: true,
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
        hasHearing: true,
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

  return { skipped: false, post: savedPost, hasHearing: true };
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

  // ① 23日時点ではpost_activeにかかわらず全契約店舗(OWNER)からヒアリングがある店舗のみ生成
  const allOwnerShops = await prisma.shop.findMany({
    where: { role: 'OWNER' },
    orderBy: { name: 'asc' },
  });
  console.log(`🏢 チェック対象店舗数: ${allOwnerShops.length}件\n`);

  let successCount = 0;
  let skipPublishedCount = 0;
  let skipNoHearingCount = 0;
  let failCount = 0;

  for (let i = 0; i < allOwnerShops.length; i++) {
    const shop = allOwnerShops[i];

    try {
      const res = await generateSingleShopHubPost(shop.id, targetYearMonth, hearingMap, false, false);
      if (res.skipped) {
        if (res.reason === 'NO_HEARING_SHEET') {
          skipNoHearingCount++;
        } else {
          console.log(`   ⏭️ [${shop.name}] 既に【PUBLISHED（公開済）】のためスキップします。`);
          skipPublishedCount++;
        }
      } else if (res.post) {
        console.log(`✅ [${shop.name}] 下書きを保存しました（文字数: ${res.post.post_text.length}字 / 自動投稿ON: ${shop.post_active}）`);
        successCount++;
      }
    } catch (genErr: any) {
      console.error(`❌ [${shop.name}] 生成・保存エラー:`, genErr.message || genErr);
      failCount++;
    }
  }

  console.log('\n=====================================================');
  console.log(`🎉 [毎月23日バッチ] 生成ジョブ完了サマリー:`);
  console.log(`   ・成功（下書き保存）: ${successCount}件`);
  console.log(`   ・スキップ（ヒアリング未記載）: ${skipNoHearingCount}件`);
  console.log(`   ・スキップ（公開済）: ${skipPublishedCount}件`);
  console.log(`   ・失敗: ${failCount}件`);
  console.log('=====================================================\n');

  return {
    successCount,
    skipNoHearingCount,
    skipPublishedCount,
    failCount,
    total: allOwnerShops.length,
  };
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
