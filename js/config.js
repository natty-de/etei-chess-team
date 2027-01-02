// Configure these values for your Supabase project (see README.md).
// Only the public Supabase URL and publishable/anon key belong here.
// NEVER put the service_role key in front-end code or Git.

export const CONFIG = {
  TEAM_NAME: "ETEI chess team",
  PUBLIC_SITE_NAME: "Forge Chess",
  SITE_URL: "https://chess.alboup.com/",
  SUPABASE_URL: "https://dsmjbhsuddtlmlklrlxo.supabase.co",
  SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImRzbWpiaHN1ZGR0bG1sa2xybHhvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTgyMjgyNzksImV4cCI6MjExMzgwNDI3OX0.GMcwO90xqf-i6KOy-PpdBH3ujJfo2T7l1mLpqzDqu0A",
  FUNCTION_REGION: "eu-west-1",
  EMAIL_DOMAIN: "team.example.com",
  CHESS_JS_VERSION: "1.4.0",
};

export function isConfigured() {
  return (
    typeof CONFIG.SUPABASE_URL === "string" &&
    CONFIG.SUPABASE_URL.startsWith("https://") &&
    !CONFIG.SUPABASE_URL.includes("YOUR_PROJECT_REF") &&
    typeof CONFIG.SUPABASE_ANON_KEY === "string" &&
    CONFIG.SUPABASE_ANON_KEY.length > 20 &&
    !CONFIG.SUPABASE_ANON_KEY.includes("YOUR_SUPABASE_ANON_KEY")
  );
}
