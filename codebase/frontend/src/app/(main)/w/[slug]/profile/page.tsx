"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { apiClient } from "@/lib/api/client";
import {
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/card";
import { Loader2, ShieldCheck, History, KeyRound, Bell, BellRing } from "lucide-react";
import { useAuthStore } from "@/lib/stores/auth-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useT } from "@/lib/i18n";
import { isLocale, type Locale } from "@/lib/i18n/types";
import {
  USER_PROFILE_QUERY_KEY,
  type ServerTheme,
} from "@/lib/api/users";
import { ProfileInfoCard } from "./components/profile-info-card";
import { ProfilePreferencesCard } from "./components/profile-preferences-card";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildWorkspaceHref } from "@/lib/workspace/href";

interface UserProfile {
  id: string;
  name: string;
  email: string;
  avatarUrl?: string | null;
  locale: Locale;
  theme: ServerTheme;
  pendingEmail?: string | null;
}

export default function ProfilePage() {
  const t = useT();
  const slug = useWorkspaceSlug();
  const syncProfile = useAuthStore((s) => s.syncProfile);
  const setLocaleStore = useLocaleStore((s) => s.setLocale);

  const { data: user, isLoading, isError } = useQuery<UserProfile>({
    queryKey: USER_PROFILE_QUERY_KEY,
    queryFn: async () => {
      const res = await apiClient.get("/users/me");
      return res.data.data ?? res.data;
    },
    staleTime: 5 * 60 * 1000,
  });

  // server 값을 client store 에 동기화한다. 저장 뒤 다시 받은 이름 · 아바타 · 테마를
  // 로그인 사용자에 맞춰 사이드바와 앱 전체 테마(ThemeSync)가 바로 쓰게 한다.
  // 카드의 테마 미리보기는 theme-store 의 preview 로 따로 두므로 본 effect 와 충돌하지 않는다.
  useEffect(() => {
    if (!user) return;
    if (isLocale(user.locale)) setLocaleStore(user.locale);
    syncProfile({
      id: user.id,
      name: user.name,
      avatarUrl: user.avatarUrl,
      locale: user.locale,
      theme: user.theme,
    });
  }, [user, syncProfile, setLocaleStore]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }

  if (isError || !user) {
    return (
      <div className="space-y-6">
        <h1 className="text-3xl font-bold">{t("profile.title")}</h1>
        <p className="text-sm text-[hsl(var(--destructive))]">
          {t("profile.loadFailed")}
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">{t("profile.title")}</h1>

      <ProfileInfoCard
        user={{
          name: user.name,
          email: user.email,
          pendingEmail: user.pendingEmail,
          avatarUrl: user.avatarUrl,
        }}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            {t("profile.changePassword")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <Link
            href={buildWorkspaceHref(slug, "/profile/change-password")}
            className="flex items-center gap-3 rounded-md border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--accent))]"
            data-testid="profile-change-password-link"
          >
            <KeyRound className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            <div className="flex-1">
              <p className="font-medium">
                {t("profile.changePasswordCardCta")}
              </p>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("profile.changePasswordCardHint")}
              </p>
            </div>
          </Link>
        </CardContent>
      </Card>

      <ProfilePreferencesCard
        user={{ locale: user.locale, theme: user.theme }}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            {t("profile.tabs.security")}
          </CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <Link
            href={buildWorkspaceHref(slug, "/profile/security")}
            className="flex items-center gap-3 rounded-md border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--accent))]"
          >
            <ShieldCheck className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            <div>
              <p className="font-medium">{t("profile.security.twoFactor")}</p>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("profile.security.twoFactorDescription")}
              </p>
            </div>
          </Link>
          <Link
            href={buildWorkspaceHref(slug, "/profile/sessions")}
            className="flex items-center gap-3 rounded-md border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--accent))]"
          >
            <History className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            <div>
              <p className="font-medium">{t("profile.sessions.pageTitle")}</p>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("profile.sessions.pageDescription")}
              </p>
            </div>
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            {t("profile.notifications.pageTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {/* REQ-PROFILE-005 — 알림 설정 화면으로 가는 링크 (CLE-T-EJFQ1Y) */}
          <Link
            href={buildWorkspaceHref(slug, "/profile/notifications")}
            className="flex items-center gap-3 rounded-md border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--accent))]"
          >
            <Bell className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            <div>
              <p className="font-medium">
                {t("profile.notifications.pageTitle")}
              </p>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("profile.notifications.cardDescription")}
              </p>
            </div>
          </Link>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">
            {t("profile.alerts.pageTitle")}
          </CardTitle>
        </CardHeader>
        <CardContent>
          {/* REQ-PROFILE-005 — 규칙 목록은 멤버 누구나 보므로 역할로 가리지 않는다 (CLE-T-H5GAS8) */}
          <Link
            href={buildWorkspaceHref(slug, "/profile/alerts")}
            className="flex items-center gap-3 rounded-md border border-[hsl(var(--border))] p-4 transition-colors hover:bg-[hsl(var(--accent))]"
          >
            <BellRing className="h-5 w-5 text-[hsl(var(--muted-foreground))]" />
            <div>
              <p className="font-medium">{t("profile.alerts.pageTitle")}</p>
              <p className="text-sm text-[hsl(var(--muted-foreground))]">
                {t("profile.alerts.cardDescription")}
              </p>
            </div>
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
