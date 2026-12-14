import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.join(__dirname, '../../.env') });

export const config = {
  databaseUrl: process.env.DATABASE_URL || '',
  google: {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    refreshToken: process.env.GOOGLE_REFRESH_TOKEN || '',
    spreadsheetId: process.env.SPREADSHEET_ID || '1C26cUE6ayk-uuipxKv10vJoxlE4k3L_5CTZhpdDmRoI',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || 'http://localhost:3000/api/auth/google/callback',
  },
  ai: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    claudeApiKey: process.env.CLAUDE_API_KEY || process.env.ANTHROPIC_API_KEY || '',
    anthropicWorkspaceId: process.env.ANTHROPIC_WORKSPACE_ID || 'wrkspc_01EhGaJ6J9wC4aaRtM3AcrE2',
  },
};
