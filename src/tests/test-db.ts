import { PrismaClient } from '@prisma/client';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.join(__dirname, '../../.env') });

const prisma = new PrismaClient();

async function main() {
  console.log('🔄 Supabase PostgreSQLへの接続テストを開始します...');
  
  try {
    const shopCount = await prisma.shop.count();
    console.log(`✅ Shopテーブル接続成功: 総店舗数 = ${shopCount}件`);

    const sampleShops = await prisma.shop.findMany({
      take: 3,
      select: {
        id: true,
        name: true,
        post_active: true,
        is_medical: true,
        google_location_id: true,
        keywords: {
          select: {
            main_keywords: true,
            fixed_footer: true,
            gbp_action_url: true,
          }
        }
      }
    });

    console.log('📋 サンプル店舗一覧:');
    sampleShops.forEach((s, idx) => {
      console.log(`  [${idx + 1}] ${s.name} (active: ${s.post_active}, is_medical: ${s.is_medical}, locationId: ${s.google_location_id || '未設定'})`);
    });

    const hubPostCount = await prisma.hubPost.count();
    console.log(`✅ HubPostテーブル接続成功: 現在のレコード数 = ${hubPostCount}件`);

    console.log('🎉 データベース疎通テストはすべて正常に完了しました！');
  } catch (error: any) {
    console.error('❌ データベース接続エラー:', error.message || error);
    process.exit(1);
  } finally {
    await prisma.$disconnect();
  }
}

main();
