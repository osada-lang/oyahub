import { google } from 'googleapis';
import { config } from '../config';

export const GOOGLE_SCOPES = [
  'https://www.googleapis.com/auth/business.manage',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
  'https://www.googleapis.com/auth/spreadsheets',
];

let cachedClient: InstanceType<typeof google.auth.OAuth2> | null = null;

export function getGoogleAuthClient() {
  if (cachedClient) {
    return cachedClient;
  }

  const oauth2Client = new google.auth.OAuth2(
    config.google.clientId,
    config.google.clientSecret,
    config.google.redirectUri
  );

  if (config.google.refreshToken) {
    oauth2Client.setCredentials({
      refresh_token: config.google.refreshToken,
    });
  }

  cachedClient = oauth2Client;
  return oauth2Client;
}

export function generateGoogleAuthUrl(): string {
  const client = getGoogleAuthClient();
  return client.generateAuthUrl({
    access_type: 'offline',
    scope: GOOGLE_SCOPES,
    prompt: 'consent',
  });
}

export async function exchangeCodeForTokens(code: string) {
  const client = getGoogleAuthClient();
  const { tokens } = await client.getToken(code);
  if (tokens.refresh_token) {
    client.setCredentials(tokens);
  }
  return tokens;
}
