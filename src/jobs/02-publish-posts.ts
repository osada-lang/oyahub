import { PrismaClient } from '@prisma/client';
import { publishGbpLocalPost } from '../services/gbp';
import { getCurrentTargetYearMonth } from './01-generate-drafts';

const prisma = new PrismaClient();

export async function runPublishPostsJob(targetYearMonthParam?: string) {
  const targetYearMonth = targetYearMonthParam || getCurrentTargetYearMonth();

  console.log('=====================================================');
  console.log(`📡 [毎月25日 昼12:00バッチ] GBP親ハブ記事 自動公開ジョブ開始`);
  console.log(`📅 対象年月: ${targetYearMonth}`);
  console.log('=====================================================\n');

  try {
    // 1. 公開対象の下書き（DRAFT または APPROVED）を取得
    const pendingPosts = await prisma.hubPost.findMany({
      where: {
        target_year_month: targetYearMonth,
        status: { in: ['DRAFT', 'APPROVED'] },
      },
      include: {
        shop: {
          include: { keywords: true },
        },
      },
    });

    console.log(`📋 公開対象の親ハブ記事: ${pendingPosts.length}件\n`);

    if (pendingPosts.length === 0) {
      console.log('ℹ️ 今月公開待ちの親ハブ記事はありませんでした。');
      return;
    }

    let successCount = 0;
    let skipInactiveCount = 0;
    let failCount = 0;

    for (let i = 0; i < pendingPosts.length; i++) {
      const hubPost = pendingPosts[i];
      const shop = hubPost.shop;

      console.log(`-----------------------------------------------------`);

      // ② 最新情報投稿がON（post_active === true）になっている店舗のみ自動投稿する
      if (!shop.post_active) {
        console.log(`[${i + 1}/${pendingPosts.length}] ⏭️ 店舗「${shop.name}」は最新情報自動投稿(post_active)がOFFのため、公開をスキップします。`);
        skipInactiveCount++;
        continue;
      }

      console.log(`[${i + 1}/${pendingPosts.length}] 店舗: 「${shop.name}」の公開処理中...`);

      const locationId = shop.google_location_id;
      const actionUrl = shop.keywords?.gbp_action_url;
      const isDemo = shop.name.includes('デモ') || shop.name.includes('Avenir') || (locationId && locationId.includes('demo'));

      const publishResult = await publishGbpLocalPost(
        locationId,
        hubPost.post_text,
        actionUrl,
        Boolean(isDemo)
      );

      if (publishResult.success) {
        await prisma.hubPost.update({
          where: { id: hubPost.id },
          data: {
            status: 'PUBLISHED',
            published_at: new Date(),
            gbp_post_id: publishResult.postId || null,
            error_message: null,
            updated_at: new Date(),
          },
        });

        console.log(`   🎉 Googleマップ公開成功！ (Post ID: ${publishResult.postId})`);
        successCount++;
      } else {
        await prisma.hubPost.update({
          where: { id: hubPost.id },
          data: {
            status: 'FAILED',
            error_message: publishResult.error || '公開時APIエラー',
            updated_at: new Date(),
          },
        });

        console.error(`   ❌ 公開失敗: ${publishResult.error}`);
        failCount++;
      }
    }

    console.log('\n=====================================================');
    console.log(`🎉 [毎月25日 昼12:00バッチ] 公開ジョブ完了サマリー:`);
    console.log(`   ・公開成功: ${successCount}件`);
    console.log(`   ・スキップ（自動投稿OFF）: ${skipInactiveCount}件`);
    console.log(`   ・公開失敗: ${failCount}件`);
    console.log('=====================================================\n');

    return { successCount, skipInactiveCount, failCount, total: pendingPosts.length };
  } catch (err: any) {
    console.error('❌ 公開バッチ実行エラー:', err.message || err);
    throw err;
  }
}

if (require.main === module) {
  runPublishPostsJob()
    .catch(() => process.exit(1))
    .finally(async () => {
      await prisma.$disconnect();
    });
}
