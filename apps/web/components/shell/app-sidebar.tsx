"use client";

import { Building2, Check, FileCode2, Gauge, Glasses, Languages, LogOut, Moon, Plus, Sun, UserRound } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { usePreference } from "@ui-sdk/react/preferences";
import { useEffect, useTransition } from "react";
import { logoutAction } from "@/app/(auth)/actions";
import { setModeAction } from "@/app/(app)/[tenant]/actions";
import { setLocaleAction } from "@/app/i18n-actions";
import { Brand, Coin } from "@/components/brand";
import { colorScheme } from "@/lib/color-scheme";
import { Icon } from "@/components/icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from "@/components/ui/sidebar";
import { Switch } from "@/components/ui/switch";
import type { UiMode } from "@batzio/server/friendly";
import type { NavItem, NavSection } from "@batzio/server/navigation";
import { LOCALE_NAMES, LOCALES, type Locale } from "@batzio/i18n";
import { useLocale, useT } from "@batzio/i18n/react";

export interface SidebarCompany {
  slug: string;
  name: string;
  role: string;
}

function initials(name: string) {
  return name
    .split(/\s+/)
    .map((p) => p[0])
    .join("")
    .slice(0, 2)
    .toUpperCase();
}

export function openQuickEntry() {
  window.dispatchEvent(new CustomEvent("batzio:quick"));
}

export function AppSidebar({
  sections,
  company,
  companies,
  user,
  mode,
  canUseGoggles,
  operator,
}: {
  sections: NavSection[];
  company: SidebarCompany;
  companies: SidebarCompany[];
  user: { name: string; email: string };
  mode: UiMode;
  canUseGoggles: boolean;
  /** Runs this installation: may open the operator console. */
  operator: boolean;
}) {
  const t = useT();
  const pathname = usePathname();
  const router = useRouter();
  const { resolved: resolvedTheme } = usePreference(colorScheme);
  const locale = useLocale();
  const { state, setOpenMobile } = useSidebar();
  // On phones the menu covers the page: it has done its job once the page changed.
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  const [pending, start] = useTransition();
  const base = `/${company.slug}`;
  const isActive = (item: NavItem) => {
    if (item.href === base) return pathname === base;
    if (item.exact) {
      if (pathname === item.href) return true;
      return (item.match ?? []).some((p) => pathname === p || pathname.startsWith(`${p}/`));
    }
    const prefixes = [item.href, ...(item.match ?? [])];
    return prefixes.some((p) => pathname === p || pathname.startsWith(`${p}/`));
  };

  return (
    <Sidebar collapsible="icon">
      <SidebarHeader className="px-3 pt-4 pb-2">
        <Link href={base} className="text-foreground focus-visible:ring-sidebar-ring rounded-lg px-1.5 py-1 outline-none group-data-[collapsible=icon]:mx-auto group-data-[collapsible=icon]:px-0 focus-visible:ring-2">
          {state === "expanded" ? <Brand /> : <Coin />}
          <span className="sr-only">{t("Today")}</span>
        </Link>
      </SidebarHeader>
      <SidebarContent className="gap-0">
        {sections.map((section) => (
          <SidebarGroup key={section.id} className="px-3 py-1">
            {section.label && (
              <SidebarGroupLabel>{t(section.label)}</SidebarGroupLabel>
            )}
            <SidebarMenu className="gap-0.5">
              {section.items.map((item) => (
                <SidebarMenuItem key={item.href}>
                  <SidebarMenuButton
                    render={<Link href={item.href} />}
                    isActive={isActive(item)}
                    tooltip={t(item.title)}
                  >
                    <Icon name={item.icon} />
                    <span>{t(item.title)}</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>
      <SidebarFooter className="gap-2 px-3 pb-4">
        {canUseGoggles && state === "expanded" && (
          <label title={mode === "accountant" ? t("Ledger, VAT codes & jargon on") : t("Show the ledger & jargon")} className="flex cursor-pointer items-center gap-2.5 py-2 pl-2.5 text-[0.8125rem]">
            <Glasses className="size-[1.125rem] shrink-0" />
            <span className="flex-1 leading-tight font-medium">{t("Accountant goggles")}</span>
            <Switch
              checked={mode === "accountant"}
              disabled={pending}
              onCheckedChange={(v) =>
                start(async () => {
                  await setModeAction(v ? "accountant" : "simple");
                  router.refresh();
                })
              }
            />
          </label>
        )}
        <SidebarMenu>
          <SidebarMenuItem>
            <DropdownMenu>
              <DropdownMenuTrigger render={<SidebarMenuButton size="lg" aria-label={`${company.name}, ${user.name}`} className="data-open:bg-sidebar-accent" />}>
                <span aria-hidden className="bg-hero text-hero-foreground flex size-8 shrink-0 items-center justify-center rounded-md text-xs font-semibold">
                  {initials(company.name)}
                </span>
                <span className="grid flex-1 text-left leading-tight group-data-[collapsible=icon]:hidden">
                  <span className="text-foreground truncate">{company.name}</span>
                  <span className="truncate text-xs font-normal">{user.name}</span>
                </span>
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-64" side="top" align="start">
                <DropdownMenuGroup>
                  <DropdownMenuLabel>{t("Your companies")}</DropdownMenuLabel>
                  {companies.map((c) => (
                    <DropdownMenuItem key={c.slug} render={<Link href={`/${c.slug}`} />}>
                      <Building2 /> <span className="truncate">{c.name}</span>
                      {c.slug === company.slug ? <Check className="ml-auto" /> : <span className="text-muted-foreground ml-auto text-xs">{t(c.role)}</span>}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
                <DropdownMenuItem render={<Link href="/select" />}>
                  <Plus /> {t("Another company")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="truncate">{user.email}</DropdownMenuLabel>
                  <DropdownMenuItem render={<Link href="/account" />}>
                    <UserRound /> {t("Your account")}
                  </DropdownMenuItem>
                  {operator && (
                    <DropdownMenuItem render={<Link href="/admin" />}>
                      <Gauge /> {t("Operator console")}
                    </DropdownMenuItem>
                  )}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>
                    <Languages /> {t("Language")}
                  </DropdownMenuSubTrigger>
                  <DropdownMenuSubContent>
                    <DropdownMenuRadioGroup
                      value={locale}
                      onValueChange={(l) =>
                        start(async () => {
                          await setLocaleAction(l as Locale);
                          router.refresh();
                        })
                      }
                    >
                      {LOCALES.map((l) => (
                        <DropdownMenuRadioItem key={l} value={l}>
                          {LOCALE_NAMES[l]}
                        </DropdownMenuRadioItem>
                      ))}
                    </DropdownMenuRadioGroup>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
                <DropdownMenuItem onSelect={() => colorScheme.set(resolvedTheme === "dark" ? "light" : "dark")}>
                  {resolvedTheme === "dark" ? <Sun /> : <Moon />} {resolvedTheme === "dark" ? t("Daylight, please") : t("Night mode")}
                </DropdownMenuItem>
                <DropdownMenuItem render={<Link href="/docs/api" target="_blank" />}>
                  <FileCode2 /> {t("API reference")}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                {/* The action redirects: returning its Promise would keep the item pending and the menu open. */}
                <DropdownMenuItem onSelect={() => { void logoutAction(); }}>
                  <LogOut /> {t("Sign out")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
