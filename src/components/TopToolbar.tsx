import React, { useState } from 'react';
import {
  Camera,
  Grid3X3,
  Link2,
  Layers,
  Music2,
  MousePointer2,
  Moon,
  PictureInPicture2,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Tv,
  Video,
} from 'lucide-react';
import type { CharacterId, RenderOptions, TrackingMode } from '../types/live2d';
import { useI18n } from '../i18n/translations';
import { useStudioExtras } from './studioI18nExtras';
import { LanguageSwitcher } from './LanguageSwitcher';
import {
  BrandLinkWithGuide,
  BilibiliLogoIcon,
  BILIBILI_URL,
  DiscordLogoIcon,
  DISCORD_URL,
  GitHubLogoIcon,
  GITHUB_REPO_URL,
  QQLogoIcon,
  QQ_GROUP_URL,
  XLogoIcon,
  X_POST_URL,
} from './BrandLinkWithGuide';
import { CharacterSwitcher } from './CharacterSwitcher';
import { OptionMenu, type MusicChoice } from './OptionMenu';

interface TopToolbarProps {
  activeCharacterId: CharacterId;
  onSelectCharacter: (id: CharacterId) => void;
  characterLoading?: boolean;
  trackingMode: TrackingMode;
  onChangeMode: (mode: TrackingMode) => void;
  showMeshWireframe: boolean;
  backgroundStyle: RenderOptions['backgroundStyle'];
  hasCustomBackground?: boolean;
  onUploadBackground: () => void;
  onChangeRenderOptions: (patch: Partial<RenderOptions>) => void;
  musicChoice: MusicChoice;
  hasCustomMusic?: boolean;
  onChangeMusic: (choice: MusicChoice) => void;
  onUploadMusic: () => void;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onSnapshot: () => void;
  onCopyShareUrl: () => void;
  stageConnected?: boolean;
  onOpenPopoutStage?: () => void;
  faceDetected: boolean;
  petBridgeAvailable?: boolean;
  petOpen?: boolean;
  petBusy?: boolean;
  onTogglePet?: () => void;
}

const MODE_ITEMS: Array<{ id: TrackingMode; icon: React.ReactNode }> = [
  { id: 'cursor', icon: <MousePointer2 className="w-3.5 h-3.5" /> },
  { id: 'demo', icon: <Sparkles className="w-3.5 h-3.5" /> },
  { id: 'webcam', icon: <Video className="w-3.5 h-3.5" /> },
  { id: 'manual', icon: <SlidersHorizontal className="w-3.5 h-3.5" /> },
];

const BG_CYCLE: Array<RenderOptions['backgroundStyle']> = ['studio', 'dark', 'transparent', 'chroma'];

export const TopToolbar: React.FC<TopToolbarProps> = React.memo(
  ({
    activeCharacterId,
    onSelectCharacter,
    characterLoading = false,
    trackingMode,
    onChangeMode,
    showMeshWireframe,
    backgroundStyle,
    hasCustomBackground = false,
    onUploadBackground,
    onChangeRenderOptions,
    musicChoice,
    hasCustomMusic = false,
    onChangeMusic,
    onUploadMusic,
    theme,
    onToggleTheme,
    onSnapshot,
    onCopyShareUrl,
    stageConnected = false,
    onOpenPopoutStage,
    faceDetected,
    petBridgeAvailable = false,
    petOpen = false,
    petBusy = false,
    onTogglePet,
  }) => {
    const { locale, t, getBgLabel, getModeLabel } = useI18n();
    const extras = useStudioExtras(locale);
    const [modeTip, setModeTip] = useState<string | null>(null);
    const backgroundItems = [
      ...BG_CYCLE.map((id) => ({
        id,
        label: getBgLabel(id),
        active: backgroundStyle === id,
        onSelect: () => onChangeRenderOptions({ backgroundStyle: id }),
      })),
      ...(hasCustomBackground
        ? [{
            id: 'image',
            label: getBgLabel('image'),
            active: backgroundStyle === 'image',
            onSelect: () => onChangeRenderOptions({ backgroundStyle: 'image' }),
          }]
        : []),
      {
        id: 'upload',
        label: t.uploadBg,
        onSelect: onUploadBackground,
      },
    ];
    const musicItems = [
      {
        id: 'default',
        label: t.musicDefault,
        active: musicChoice === 'default',
        onSelect: () => onChangeMusic('default'),
      },
      ...(hasCustomMusic
        ? [{
            id: 'custom',
            label: t.musicCustom,
            active: musicChoice === 'custom',
            onSelect: () => onChangeMusic('custom'),
          }]
        : []),
      {
        id: 'upload',
        label: t.musicUpload,
        onSelect: onUploadMusic,
      },
      {
        id: 'off',
        label: t.musicOff,
        active: musicChoice === 'off',
        onSelect: () => onChangeMusic('off'),
      },
    ];
    return (
      <>
      <header className="fixed top-3 left-3 right-3 z-30 h-13 px-3 rounded-[18px] hig-material flex items-center justify-between gap-2">
        {/* Left: Brand Link + Character Switcher Capsule */}
        <div className="flex items-center gap-2 shrink-0 pl-1">
          <BrandLinkWithGuide />
          <CharacterSwitcher
            activeCharacterId={activeCharacterId}
            onSelectCharacter={onSelectCharacter}
            loading={characterLoading}
          />
        </div>

        {/* Center: Segmented Mode Switcher */}
        <nav
          aria-label="Mode"
          className="flex items-center p-1 rounded-full gap-0.5 shrink-0"
          style={{
            background: 'var(--md-sys-color-surface-container-high)',
            border: '1px solid var(--md-sys-color-outline-variant)',
          }}
        >
          {MODE_ITEMS.map((item) => {
            const active = trackingMode === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onChangeMode(item.id)}
                aria-label={getModeLabel(item.id)}
                onMouseEnter={() => setModeTip(getModeLabel(item.id))}
                onMouseLeave={() => setModeTip(null)}
                onFocus={() => setModeTip(getModeLabel(item.id))}
                onBlur={() => setModeTip(null)}
                className="md3-interactive relative flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
                style={{
                  background: active ? 'var(--md-sys-color-primary)' : 'transparent',
                  color: active
                    ? 'var(--md-sys-color-on-primary)'
                    : 'var(--md-sys-color-on-surface-variant)',
                  boxShadow: active ? 'var(--hig-shadow-sm)' : 'none',
                }}
              >
                {item.icon}
                <span className="hidden min-[1440px]:inline">{getModeLabel(item.id)}</span>
                {item.id === 'webcam' && faceDetected && (
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ background: active ? '#6EF24C' : '#238626' }}
                  />
                )}
              </button>
            );
          })}
        </nav>

        {/* Right: Stage Actions + Utilities */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => onChangeRenderOptions({ showMeshWireframe: !showMeshWireframe })}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-2.5 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: showMeshWireframe
                ? 'var(--md-sys-color-secondary-container)'
                : 'var(--md-sys-color-surface-container)',
              color: showMeshWireframe
                ? 'var(--md-sys-color-on-secondary-container)'
                : 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            title={`${t.wireframe} (W)`}
          >
            <Grid3X3 className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.wireframe}</span>
          </button>

          <OptionMenu
            ariaLabel={t.switchBg}
            icon={<Layers className="w-3.5 h-3.5" />}
            label={getBgLabel(backgroundStyle)}
            highlighted={backgroundStyle === 'image'}
            items={backgroundItems}
          />

          <OptionMenu
            ariaLabel={t.music}
            icon={<Music2 className="w-3.5 h-3.5" />}
            label={t.music}
            highlighted={musicChoice !== 'off'}
            items={musicItems}
          />

          <button
            type="button"
            onClick={onCopyShareUrl}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface-variant)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
            title={t.shareLink}
            aria-label={t.shareLink}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.shareLink}</span>
          </button>

          <button
            type="button"
            onClick={onSnapshot}
            className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer"
            style={{
              background: 'var(--md-sys-color-primary-container)',
              color: 'var(--md-sys-color-on-primary-container)',
            }}
            title={t.snapshot}
          >
            <Camera className="w-3.5 h-3.5" />
            <span className="hidden min-[1440px]:inline">{t.snapshot}</span>
          </button>

          {onOpenPopoutStage && (
            <button
              type="button"
              onClick={onOpenPopoutStage}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-2.5 rounded-full text-[12px] font-medium cursor-pointer whitespace-nowrap"
              style={{
                background: stageConnected
                  ? 'var(--md-sys-color-tertiary-container)'
                  : 'var(--md-sys-color-surface-container)',
                color: stageConnected
                  ? 'var(--md-sys-color-on-tertiary-container)'
                  : 'var(--md-sys-color-on-surface-variant)',
                border: stageConnected
                  ? '1px solid var(--md-sys-color-tertiary)'
                  : '1px solid var(--md-sys-color-outline-variant)',
              }}
              title={extras.popoutStageTooltip}
              aria-label={extras.popoutStage}
            >
              <Tv className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">
                {stageConnected ? extras.popoutStageActive : extras.popoutStage}
              </span>
              {stageConnected && (
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#49C936' }} />
              )}
            </button>
          )}

          {petBridgeAvailable && onTogglePet && (
            <button
              type="button"
              disabled={petBusy}
              onClick={onTogglePet}
              className="md3-interactive flex items-center gap-1.5 h-8.5 px-3 rounded-full text-[12px] font-medium cursor-pointer disabled:opacity-60 whitespace-nowrap"
              style={{
                background: petOpen
                  ? 'var(--md-sys-color-primary)'
                  : 'var(--md-sys-color-secondary-container)',
                color: petOpen
                  ? 'var(--md-sys-color-on-primary)'
                  : 'var(--md-sys-color-on-secondary-container)',
                boxShadow: petOpen ? 'var(--hig-shadow-sm)' : 'none',
              }}
              title={petOpen ? t.petRecall : t.petMode}
            >
              <PictureInPicture2 className="w-3.5 h-3.5" />
              <span className="hidden min-[1440px]:inline">{petOpen ? t.petRunning : t.petMode}</span>
              {petOpen && (
                <span className="w-1.5 h-1.5 rounded-full animate-pulse" style={{ background: '#6EF24C' }} />
              )}
            </button>
          )}

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.githubTooltip}
            title={t.githubTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <GitHubLogoIcon />
          </a>

          <a
            href={BILIBILI_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.biliTooltip}
            title={t.biliTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <BilibiliLogoIcon />
          </a>

          <a
            href={X_POST_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.xPostTooltip}
            title={t.xPostTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <XLogoIcon />
          </a>

          <a
            href={QQ_GROUP_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.qqTooltip}
            title={t.qqTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <QQLogoIcon />
          </a>

          <a
            href={DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={t.discordTooltip}
            title={t.discordTooltip}
            className="md3-interactive flex w-8.5 h-8.5 rounded-full items-center justify-center cursor-pointer shrink-0"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            <DiscordLogoIcon />
          </a>

          <LanguageSwitcher />

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={t.toggleTheme}
            title={`${t.toggleTheme} (D)`}
            className="md3-interactive w-8.5 h-8.5 rounded-full flex items-center justify-center cursor-pointer"
            style={{
              background: 'var(--md-sys-color-surface-container)',
              color: 'var(--md-sys-color-on-surface)',
              border: '1px solid var(--md-sys-color-outline-variant)',
            }}
          >
            {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>
      {modeTip && (
        <div
          role="status"
          className="fixed bottom-4 left-[300px] z-30 h-10 px-3.5 rounded-full hig-material flex items-center text-[12.5px] font-medium pointer-events-none"
          style={{ color: 'var(--md-sys-color-on-surface)' }}
        >
          {modeTip}
        </div>
      )}
      </>
    );
  }
);
