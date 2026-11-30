import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { useCallback, useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { viewerSettingsRpc, PDF_LAYOUT_OPTIONS, type PdfLayout, type ViewerSettings } from "../shared/settings";
import { OPEN_OPTIONS, type OpenPreference } from "./open-target";
import { saveViewerSettings, useViewerPreferences } from "./viewer-preferences";
import { type Styles, ToolbarButton } from "./ui";

// The settings the viewer itself acts on, reachable from the reader's toolbar as well as from Paseo's
// Settings, so the layout and the reading position can be changed where the document is.
export function ViewerSettingsPanel({ theme, styles, showLayout, onClose, onLayoutChange }: {
  theme: PluginTheme;
  styles: Styles;
  showLayout: boolean;
  onClose(): void;
  onLayoutChange(layout: PdfLayout): void;
}) {
  const values = useViewerPreferences();
  const readRpc = useRpc(viewerSettingsRpc.read);
  const read = useCallback(() => readRpc({}), [readRpc]);
  const write = useRpc(viewerSettingsRpc.write);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  // The option just pressed is shown at once: the save is a round trip, and a setting that looks
  // unpressed for a moment reads as a missed tap.
  const [pressed, setPressed] = useState<Partial<ViewerSettings>>({});
  const shown: ViewerSettings = { ...values, ...pressed };

  const save = async (patch: Partial<ViewerSettings>) => {
    setPressed((current) => ({ ...current, ...patch }));
    setSaving(true);
    setFailed(false);
    const saved = await saveViewerSettings(read, write, patch);
    setSaving(false);
    if (saved) {
      setPressed((current) => {
        const next = { ...current };
        for (const key of Object.keys(patch) as (keyof ViewerSettings)[]) delete next[key];
        return next;
      });
    } else {
      setPressed({});
      setFailed(true);
    }
  };

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: styles.gutter, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
        <Text accessibilityRole="header" style={{ flex: 1, color: theme.colors.foreground, fontSize: 15, fontWeight: "600" }}>Settings</Text>
        <ToolbarButton theme={theme} styles={styles} icon="X" accessibilityLabel="Close settings" onPress={onClose} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: styles.gutter, paddingBottom: styles.gutter + styles.bottomInset, gap: 20 }}>
        <Section theme={theme} styles={styles} title="Reading">
          {showLayout ? (
            <Setting theme={theme} styles={styles}
              label="PDF layout"
              hint="How a PDF without a layout saved for it opens: Column scrolls like paper, One page fits a page to the panel.">
              <Choice theme={theme} styles={styles} disabled={saving} label="PDF layout"
                value={values.pdfLayout}
                options={PDF_LAYOUT_OPTIONS}
                onChange={(pdfLayout) => { onLayoutChange(pdfLayout); void save({ pdfLayout }); }} />
            </Setting>
          ) : null}
          <Setting theme={theme} styles={styles}
            label="Remember reading position"
            hint="Off opens every document at its first page and saves no page, zoom or sheet window.">
            <Choice theme={theme} styles={styles} disabled={saving} label="Remember reading position"
              value={values.rememberPosition ? "on" : "off"}
              options={[{ label: "On", value: "on" }, { label: "Off", value: "off" }]}
              onChange={(choice) => void save({ rememberPosition: choice === "on" })} />
          </Setting>
        </Section>
        <Section theme={theme} styles={styles} title="Documents">
          <Setting theme={theme} styles={styles}
            label="Show changed documents after each turn"
            hint="A timeline card lists the documents whose modified time falls inside the turn, whoever changed them.">
            <Choice theme={theme} styles={styles} disabled={saving} label="Show changed documents after each turn"
              value={values.turnCards ? "on" : "off"}
              options={[{ label: "On", value: "on" }, { label: "Off", value: "off" }]}
              onChange={(choice) => void save({ turnCards: choice === "on" })} />
          </Setting>
          <Setting theme={theme} styles={styles}
            label="Color file types"
            hint="File icons take a color per type in Documents and turn cards; off shows every icon in gray.">
            <Choice theme={theme} styles={styles} disabled={saving} label="Color file types"
              value={values.kindColors ? "on" : "off"}
              options={[{ label: "On", value: "on" }, { label: "Off", value: "off" }]}
              onChange={(choice) => void save({ kindColors: choice === "on" })} />
          </Setting>
          <Setting theme={theme} styles={styles}
            label="Open documents"
            hint="On a wide window: side by side, full view, or auto from 1,100 pt. A Documents panel on screen always shows the document.">
            <Choice theme={theme} styles={styles} disabled={saving} label="Open documents"
              value={values.openDocuments ?? "auto"}
              options={OPEN_OPTIONS.map((option) => ({ label: option.label, value: option.value }))}
              onChange={(choice) => void save({ openDocuments: choice as OpenPreference })} />
          </Setting>
        </Section>
        {failed ? (
          <Text style={styles.danger} accessibilityRole="alert">
            These settings could not be saved: another device changed them first. Try again.
          </Text>
        ) : null}
        <Text style={styles.muted}>These settings apply to every device using this Paseo host.</Text>
      </ScrollView>
    </View>
  );
}

function Section({ theme, styles, title, children }: { theme: PluginTheme; styles: Styles; title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 8 }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600", letterSpacing: 0.4, textTransform: "uppercase" }}>{title}</Text>
      <View style={[styles.card, { padding: 12, gap: 16 }]}>{children}</View>
    </View>
  );
}

function Setting({ theme, styles, label, hint, children }: { theme: PluginTheme; styles: Styles; label: string; hint: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 14 }}>{label}</Text>
      <Text style={[styles.muted, { lineHeight: 17 }]}>{hint}</Text>
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>{children}</View>
    </View>
  );
}

function Choice<T extends string>({ theme, styles, label, value, options, onChange, disabled }: {
  theme: PluginTheme;
  styles: Styles;
  label: string;
  value: T;
  options: readonly { label: string; value: T }[];
  onChange(value: T): void;
  disabled: boolean;
}) {
  return (
    <>
      {options.map((option) => (
        <ToolbarButton
          key={option.value}
          theme={theme}
          styles={styles}
          label={option.label}
          variant="toggle"
          selected={option.value === value}
          disabled={disabled}
          accessibilityLabel={`${label}: ${option.label}`}
          onPress={() => { if (option.value !== value) onChange(option.value); }}
        />
      ))}
    </>
  );
}
