/**
 * The background editor (Settings → Appearance → Edit picture): a person's own picture, softened, dimmed, tinted, grained or dithered to taste,
 * and never past what keeps the app's words readable over it.
 *
 *   ╭────────── preview ──────────╮     the picture as the app will draw it; drag it to say what stays in view
 *   ╰─────────────────────────────╯
 *        ( Light | Dark )   ( Wide | Narrow )       both looks; and on a computer, two window shapes
 *   ✦ Let Sylo enhance this                      your Sylo looks at a small copy and sends back a recipe (design/backdrop/recipe.ts)
 *   Soften  ──●────────────
 *   Dim     ░░░░●──────────     the track under the floor is a stop: the thumb does not go there, and the row says "Kept readable"
 *   Grain   ●──────────────
 *   Dither  ●──────────────
 *   Tint    (∅) (●) (●) (●) (●) (●)     none, the picture's own colours, your highlight colour; a strength once one is chosen
 *                       Reset   [ Done ]
 *
 * A background editor with a slider for blur/soften, custom tints, and noise and dither sliders. Every
 * value is held to the picture's floors (design/backdrop/edit.ts): the sliders are how far past them a person goes, never under.
 */
import { useLingui } from "@lingui/react/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Platform, StyleSheet, useWindowDimensions, View } from "react-native";

import { chatTheme, haptic, useChatTheme, useTheme } from "@/design";
import { LIGHT_CAP, type Look, MAX_DIM, MAX_GRAIN, MAX_TINT } from "@/design/backdrop/derive";
import { MOST_ZOOM } from "@/design/backdrop/fit";
import { MOST_BLUR } from "@/design/backdrop/plan";
import { useBackdrop } from "@/design/backdrop-store";
import { sentenceCase, useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Segmented, Text } from "@/ui";
import { Slider } from "@/ui/Slider";

import { type Glyph, Group, QuietLine, Row, SettingsPage } from "../parts";
import { backgroundProblem } from "../words";
import { canAskSylo, watchAskSylo } from "./ask-sylo";
import { EditorPreview, type PreviewShape } from "./EditorPreview";
import { type Recipe, useBackgroundEditor } from "./use-editor";

const WEB = Platform.OS === "web";
/** The windows a computer's preview stands for. */
const WINDOWS = { wide: { width: 1440, height: 900 }, narrow: { width: 620, height: 820 } } as const;
type Shape = keyof typeof WINDOWS;
/** The preview's size on the screen, at most. */
const MOST = { width: 420, height: 380 } as const;
const SWATCH = 30;
const ENHANCE: Glyph = { ios: "sparkles", android: "auto_awesome", web: "auto_awesome" };
/** Under this width a window on the web is previewed as itself, with no choice of shapes. */
const NARROW_BELOW = 600;
const isDev = __DEV__;

/** Dev: `?set=specks:0.08,dither:0.5,dark:0.8,tint:3366CC@0.2` as a recipe (a number a value; `specks` is Grain; `tint` a colour and its strength). */
function devRecipe(set: string | undefined): Recipe | null {
  if (!isDev || typeof set !== "string" || set.length === 0) return null;
  const recipe: Recipe = {};
  for (const part of set.split(",")) {
    const [key, value = ""] = part.split(":");
    if (key === "tint") {
      const [color = "", strength = "0.18"] = value.split("@");
      recipe.tint = color === "none" ? null : { color: `#${color}`, strength: Number(strength) };
    } else if (key === "specks") recipe.grain = Number(value);
    else if (key === "blur" || key === "dark" || key === "light" || key === "dither") recipe[key] = Number(value);
  }
  return recipe;
}

export function BackgroundEditor() {
  const { t } = useLingui();
  const { colors, scheme } = useTheme();
  const window = useWindowDimensions();
  const name = sentenceCase(useAgentName());
  const highlight = chatTheme(useChatTheme()).shades[scheme].bubble;
  // what Sylo is told with the picture when it is asked to enhance it: the highlight colour, and what the picture is behind
  // the kept picture its row's Edit asked for (./BackgroundTiles.tsx), and whether it is the one for dark; none: the picture on show
  const asked = useLocalSearchParams<{ id?: string; night?: string }>();
  const editor = useBackgroundEditor({
    highlight,
    shape: WEB && window.width >= NARROW_BELOW ? "wide" : "phone",
    ...(typeof asked.id === "string" && asked.id !== "" ? { id: asked.id } : {}),
    night: asked.night === "1",
  });
  const [shape, setShape] = useState<Shape>("wide");
  // Done could not keep what was made
  const [unkept, setUnkept] = useState(false);
  const [width, setWidth] = useState(0);
  // whether there is a Sylo to ask (the chat linked, its connection speaking the capability): looked at again when a chat links or lets go
  const canAsk = useSyncExternalStore(watchAskSylo, canAskSylo, () => false);
  // the picture went while the editor was open (signed out, removed elsewhere): nothing left to edit
  const gone = useBackdrop((s) => s.photo === null);
  useEffect(() => {
    if (gone && router.canGoBack()) router.back();
  }, [gone]);
  // Dev (never in a store build): ?set=… moves the sliders once the picture is open, and ?done=1 then presses Done, so a simulator with no finger
  // on it can be taken through an edit (the copy made again by the phone's own tools, kept, and there at the next launch)
  const dev = useLocalSearchParams<{ set?: string; done?: string }>();
  const ready = editor.phase === "ready";
  const devRan = useRef(false);
  useEffect(() => {
    if (!isDev || !ready || devRan.current || editor.phase !== "ready") return;
    const recipe = devRecipe(dev.set);
    if (recipe === null) return;
    devRan.current = true;
    editor.apply(recipe);
    if (dev.done === "1") {
      const press = editor.done;
      const timer = setTimeout(() => void press().then((kept) => console.warn(`[backdrop] edit ${kept ? "kept" : "not kept"}`)), 1500);
      return () => clearTimeout(timer);
    }
    return undefined;
    // once, when the picture has opened
  }, [ready]);

  if (editor.phase !== "ready") {
    return (
      <SettingsPage title={t`Background`}>
        {editor.phase === "opening" ? (
          <View style={styles.waiting}>
            <ActivityIndicator color={colors.text.secondary} />
          </View>
        ) : (
          <QuietLine first text={backgroundProblem("unreadable")} />
        )}
      </SettingsPage>
    );
  }

  const { values, got, enhancing } = editor;
  // a phone's preview is the phone's own shape; a computer's is one of two windows
  // (a browser on a phone, or a window as narrow as one, is shown as itself)
  const shapes = WEB && window.width >= NARROW_BELOW;
  const stands = shapes ? WINDOWS[shape] : { width: window.width, height: window.height };
  const room = Math.min(MOST.width, Math.max(160, width));
  const scale = Math.min(room / stands.width, Math.min(MOST.height, window.height * 0.46) / stands.height);
  const preview: PreviewShape = { width: Math.round(stands.width * scale), height: Math.round(stands.height * scale), window: stands };
  const light = editor.look === "light" && got.light !== null;
  const dimRange = light && got.range.light !== null ? got.range.light : got.range.dark;
  // back to Appearance; a page opened straight at the editor has nowhere to go back to
  const close = () => {
    if (router.canGoBack()) router.back();
    else router.replace("/settings/appearance" as Href);
  };
  const tints = [...new Set([...editor.swatches, highlight].map((c) => c.toUpperCase()))].slice(0, 5);

  return (
    <SettingsPage
      title={t`Background`}
      actions={
        <View style={styles.actions}>
          <View style={styles.action}>
            <Button label={t`Reset`} variant="ghost" onPress={editor.reset} disabled={editor.saving} />
          </View>
          <View style={styles.action}>
            <Button
              label={t`Done`}
              loading={editor.saving}
              onPress={() => {
                setUnkept(false);
                void editor.done().then((kept) => {
                  if (kept) close();
                  // said, not left as a spinner that stops: the picture changed under the editor, or its copy could not be made or written
                  else setUnkept(true);
                });
              }}
              testID="background-done"
            />
          </View>
        </View>
      }
    >
      <View onLayout={(e) => setWidth(e.nativeEvent.layout.width)} style={styles.stage}>
        {width > 0 ? (
          <EditorPreview
            photo={editor.photo}
            uri={editor.uri}
            look={light ? "light" : "dark"}
            shape={preview}
            focal={editor.focal}
            onFocal={editor.setFocal}
            veil={{
              dim: light ? values.light : values.dark,
              r: values.tintR,
              g: values.tintG,
              b: values.tintB,
              strength: values.tintShown,
              grain: values.grain,
            }}
            name={name}
          />
        ) : null}
        <View style={styles.switches}>
          {got.light !== null ? (
            <Segmented<Look>
              label={t`Mode`}
              size="compact"
              options={[
                { id: "light", label: t`Light` },
                { id: "dark", label: t`Dark` },
              ]}
              value={editor.look}
              onChange={editor.setLook}
            />
          ) : null}
          {shapes ? (
            <Segmented<Shape>
              label={t`Window`}
              size="compact"
              options={[
                { id: "wide", label: t`Wide` },
                { id: "narrow", label: t`Narrow` },
              ]}
              value={shape}
              onChange={setShape}
            />
          ) : null}
        </View>
        {got.light === null ? <QuietLine text={t`In Light mode this picture keeps its dark look.`} /> : null}
      </View>

      {canAsk ? (
        <Group
          plain
          note={
            enhancing.state === "failed"
              ? enhancing.why === "unavailable"
                ? t`${name} can't be reached right now.`
                : enhancing.why === "sparks"
                  ? t`Not enough Sparks for this today.`
                  : enhancing.again
                    ? t`${name} couldn't finish. Nothing has changed.`
                    : t`${name} couldn't do it this time. Your picture is as it was.`
              : enhancing.state === "done"
                ? (enhancing.note ?? (editor.undoEnhance !== null ? t`Done. Undo puts back what you had.` : t`Done. Reset puts the app's own look back.`))
                : t`Sends ${name} a small copy of this picture.`
          }
        >
          {enhancing.state === "working" ? (
            <Row icon={ENHANCE} title={t`${name} is looking…`} action={{ label: t`Cancel`, onPress: editor.cancelEnhance }} />
          ) : (
            <Row
              icon={ENHANCE}
              title={enhancing.state === "failed" && enhancing.again ? t`Try again` : t`Let ${name} enhance this`}
              tone="action"
              disabled={editor.saving || (enhancing.state === "failed" && !enhancing.again && enhancing.why !== "unavailable" && enhancing.why !== "sparks")}
              onPress={editor.enhance}
              // what Sylo did can be taken back, until the person moves something themselves
              {...(enhancing.state === "done" && editor.undoEnhance !== null ? { action: { label: t`Undo`, onPress: editor.undoEnhance } } : {})}
            />
          )}
        </Group>
      ) : null}

      <Group plain>
        <SliderRow label={t`Zoom`}>
          <Slider
            label={t`Zoom`}
            value={values.zoom}
            min={1}
            max={MOST_ZOOM}
            steps={60}
            onStep={(v) => editor.moved("zoom", false, v)}
            onRelease={(v) => editor.moved("zoom", true, v)}
            testID="background-zoom"
          />
        </SliderRow>
        <SliderRow label={t`Soften`} note={editor.onFloor.blur && got.range.blur[0] > 0 ? t`Kept readable` : undefined}>
          <Slider
            label={t`Soften`}
            value={values.blur}
            min={0}
            max={MOST_BLUR}
            floor={got.range.blur[0]}
            onStep={(v) => editor.moved("blur", false, v)}
            onRelease={(v) => editor.moved("blur", true, v)}
            testID="background-soften"
          />
        </SliderRow>
        <SliderRow label={t`Dim`} note={(light ? editor.onFloor.light : editor.onFloor.dark) && dimRange[0] > 0 ? t`Kept readable` : undefined}>
          {/* one slider a look: each keeps its own value and its own floor */}
          {light ? (
            <Slider
              key="light"
              label={t`Dim`}
              value={values.light}
              min={0}
              max={LIGHT_CAP}
              floor={dimRange[0]}
              onRelease={(v) => editor.moved("light", true, v)}
              testID="background-dim"
            />
          ) : (
            <Slider
              key="dark"
              label={t`Dim`}
              value={values.dark}
              min={0}
              max={MAX_DIM}
              floor={dimRange[0]}
              onRelease={(v) => editor.moved("dark", true, v)}
              testID="background-dim"
            />
          )}
        </SliderRow>
        <SliderRow label={t`Grain`}>
          <Slider
            label={t`Grain`}
            value={values.grain}
            min={0}
            max={MAX_GRAIN}
            onStep={(v) => editor.moved("specks", false, v)}
            onRelease={(v) => editor.moved("specks", true, v)}
            testID="background-grain"
          />
        </SliderRow>
        <SliderRow label={t`Dither`}>
          <Slider
            label={t`Dither`}
            value={values.dither}
            min={0}
            max={1}
            onStep={(v) => editor.moved("dither", false, v)}
            onRelease={(v) => editor.moved("dither", true, v)}
            testID="background-dither"
          />
        </SliderRow>
      </Group>

      <Group plain title={t`Tint`}>
        <View style={styles.tints} accessibilityRole="radiogroup" accessibilityLabel={t`Tint`}>
          <Swatch label={t`No tint`} on={editor.tint === null} onPress={() => editor.setTint(null)} ring={colors.text.primary}>
            <SymbolView name={{ ios: "circle.slash", android: "block", web: "block" }} size={18} tintColor={colors.text.secondary} />
          </Swatch>
          {tints.map((color, n) => (
            <Swatch
              key={color}
              label={color === highlight.toUpperCase() ? t`Your highlight colour` : t`Colour ${n + 1} from your picture`}
              on={editor.tint?.toUpperCase() === color}
              onPress={() => editor.setTint(color)}
              ring={color}
              fill={color}
            />
          ))}
        </View>
        {editor.tint !== null ? (
          <SliderRow label={t`Strength`}>
            <Slider
              label={t`Tint strength`}
              value={values.tintStrength}
              min={0}
              max={MAX_TINT}
              onStep={(v) => editor.moved("tint", false, v)}
              onRelease={(v) => editor.moved("tint", true, v)}
              testID="background-tint"
            />
          </SliderRow>
        ) : null}
      </Group>
      {unkept ? <QuietLine text={t`That couldn't be kept. Try again.`} /> : null}
    </SettingsPage>
  );
}

/** A slider with its name over it, and a quiet word at the name's end where the slider is being held. */
function SliderRow({ label, note, children }: { label: string; note?: string; children: React.ReactNode }) {
  return (
    <View style={styles.row}>
      <View style={styles.rowHead}>
        <Text variant="subheadline" style={styles.rowLabel}>
          {label}
        </Text>
        {note ? (
          <Text variant="footnote" color="tertiary" numberOfLines={1}>
            {note}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Swatch({
  label,
  on,
  onPress,
  ring,
  fill,
  children,
}: {
  label: string;
  on: boolean;
  onPress: () => void;
  ring: string;
  fill?: string;
  children?: React.ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={() => {
        if (!on) haptic("select");
        onPress();
      }}
      pressScale="pressSmall"
      accessibilityRole="radio"
      accessibilityLabel={label}
      accessibilityState={{ checked: on }}
      aria-checked={on}
      {...(WEB ? ({ title: label } as object) : null)}
      style={styles.swatchHit}
    >
      <View
        style={[
          styles.swatch,
          { backgroundColor: fill ?? colors.bg.muted, boxShadow: on ? `0 0 0 2.5px ${colors.bg.surface}, 0 0 0 4.5px ${ring}` : undefined },
        ]}
      >
        {children}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  waiting: { paddingVertical: 48, alignItems: "center" },
  stage: { alignItems: "center", gap: 12, paddingTop: 4, paddingBottom: 8 },
  switches: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 12 },
  row: { paddingHorizontal: 16, paddingTop: 12, paddingBottom: 4 },
  rowHead: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  rowLabel: { flexShrink: 1 },
  tints: { flexDirection: "row", flexWrap: "wrap", paddingHorizontal: 8, paddingVertical: 6 },
  swatchHit: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  swatch: { width: SWATCH, height: SWATCH, borderRadius: SWATCH / 2, alignItems: "center", justifyContent: "center" },
  actions: { flexDirection: "row", gap: 12 },
  action: { flex: 1 },
});
