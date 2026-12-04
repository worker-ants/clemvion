"use client";

import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useCopyToClipboard } from "@/lib/hooks/use-copy-to-clipboard";
import { useT } from "@/lib/i18n";
import { getWebhookBaseUrl } from "@/lib/utils/webhook-url";
import { IDENTITY_SERVER_EXAMPLES, buildIdentityBootSnippet } from "./identity-examples";
import { draftToBootInput } from "./snippet-input";
import type { WebChatDraft } from "./use-appearance-draft";

interface Props {
  endpointPath: string;
  draft: WebChatDraft;
}

const STEP_KEYS = [
  "webChat.identity.guide.step1",
  "webChat.identity.guide.step2",
  "webChat.identity.guide.step3",
  "webChat.identity.guide.step4",
  "webChat.identity.guide.step5",
  "webChat.identity.guide.step6",
] as const;

const CAFE24_KEYS = [
  "webChat.identity.guide.cafe24Secret",
  "webChat.identity.guide.cafe24MemberId",
  "webChat.identity.guide.cafe24Source",
] as const;

/**
 * 고객 식별 설치 안내 (CLE-WEBCHAT-IDENTITY-SECRET 「설치 안내」 · 「Cafe24 쇼핑몰」).
 * 뷰어도 본다. 시크릿 평문은 넣지 않는다. 기본은 접혀 있다.
 */
export function IdentityInstallGuide({ endpointPath, draft }: Props) {
  const t = useT();
  const copy = useCopyToClipboard();
  const [open, setOpen] = useState(false);

  const bootSnippet = useMemo(
    () =>
      buildIdentityBootSnippet(
        draftToBootInput(draft, {
          apiBase: getWebhookBaseUrl(),
          triggerEndpointPath: endpointPath,
        }),
      ),
    [draft, endpointPath],
  );

  const copyExample = (code: string) =>
    void copy(code, {
      success: t("webChat.identity.guide.copied"),
      error: t("webChat.identity.guide.copyError"),
    });

  return (
    <div className="space-y-3">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? (
          <ChevronDown className="mr-1 h-4 w-4" />
        ) : (
          <ChevronRight className="mr-1 h-4 w-4" />
        )}
        {open ? t("webChat.identity.guide.hide") : t("webChat.identity.guide.show")}
      </Button>

      {open && (
        <div className="space-y-5 text-sm">
          <section className="space-y-2">
            <h4 className="font-medium">{t("webChat.identity.guide.stepsTitle")}</h4>
            <ol className="list-decimal space-y-1 pl-5 text-[hsl(var(--muted-foreground))]">
              {STEP_KEYS.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ol>
          </section>

          <section className="space-y-2">
            <h4 className="font-medium">{t("webChat.identity.guide.serverTitle")}</h4>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("webChat.identity.guide.serverHint")}
            </p>
            <Tabs defaultValue={IDENTITY_SERVER_EXAMPLES[0].id}>
              <TabsList>
                {IDENTITY_SERVER_EXAMPLES.map((example) => (
                  <TabsTrigger key={example.id} value={example.id}>
                    {example.label}
                  </TabsTrigger>
                ))}
              </TabsList>
              {IDENTITY_SERVER_EXAMPLES.map((example) => (
                <TabsContent key={example.id} value={example.id} className="mt-2">
                  <CodeBlock
                    testId="identity-server-example"
                    code={example.code}
                    copyLabel={t("webChat.identity.guide.copy")}
                    onCopy={() => copyExample(example.code)}
                  />
                </TabsContent>
              ))}
            </Tabs>
          </section>

          <section className="space-y-2">
            <h4 className="font-medium">{t("webChat.identity.guide.bootTitle")}</h4>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("webChat.identity.guide.bootHint")}
            </p>
            <CodeBlock
              testId="identity-boot-snippet"
              code={bootSnippet}
              copyLabel={t("webChat.identity.guide.copy")}
              onCopy={() => copyExample(bootSnippet)}
            />
          </section>

          <section className="space-y-2">
            <h4 className="font-medium">{t("webChat.identity.guide.cafe24Title")}</h4>
            <p className="text-[hsl(var(--muted-foreground))]">
              {t("webChat.identity.guide.cafe24Intro")}
            </p>
            <ul className="list-disc space-y-1 pl-5 text-[hsl(var(--muted-foreground))]">
              {CAFE24_KEYS.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}

function CodeBlock({
  testId,
  code,
  copyLabel,
  onCopy,
}: {
  testId: string;
  code: string;
  copyLabel: string;
  onCopy: () => void;
}) {
  return (
    <div className="relative">
      <pre
        data-testid={testId}
        className="overflow-x-auto rounded-md bg-[hsl(var(--muted))] p-3 pr-20 text-xs leading-relaxed"
      >
        <code>{code}</code>
      </pre>
      <Button
        variant="outline"
        size="sm"
        className="absolute right-2 top-2"
        onClick={onCopy}
      >
        <Copy className="mr-1 h-3.5 w-3.5" />
        {copyLabel}
      </Button>
    </div>
  );
}
