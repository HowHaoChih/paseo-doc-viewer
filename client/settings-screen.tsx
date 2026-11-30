import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { PDF_LAYOUT_OPTIONS, viewerSettings, type PdfLayout } from "../shared/settings";
import { kindColorsSetting } from "./use-kind-colors";
import { OPEN_OPTIONS, openPreference, type OpenPreference } from "./open-target";
import { rememberViewerSettings } from "./viewer-preferences";

export function ViewerSettings({ theme }: PluginSurfaceProps) {
  const settings = useSettings(viewerSettings);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };
  if (settings.status === "loading") return <Text style={muted}>Loading settings…</Text>;
  if (settings.status !== "ready") {
    return (
      <SettingsSection title="Agent turns">
        <Text style={muted}>{settings.error}</Text>
        <SettingsAction label="Try again" actionLabel="Reload" onPress={settings.reload} />
        {settings.status === "invalid" ? <SettingsAction label="Restore default settings" actionLabel="Reset" onPress={settings.reset} /> : null}
      </SettingsSection>
    );
  }
  const values = settings.values;
  const saveKindColors = async (kindColors: boolean) => {
    if (await settings.save({ ...values, kindColors }, settings.revision)) {
      kindColorsSetting.set(kindColors);
      rememberViewerSettings({ kindColors });
    }
  };
  const saveOpenDocuments = async (openDocuments: OpenPreference) => {
    if (await settings.save({ ...values, openDocuments }, settings.revision)) {
      openPreference.set(openDocuments);
      rememberViewerSettings({ openDocuments });
    }
  };
  // The reader reads its own layout and position setting from this cache, so a save here shows there.
  const savePreference = async (patch: { pdfLayout?: PdfLayout; rememberPosition?: boolean }) => {
    if (!(await settings.save({ ...values, ...patch }, settings.revision))) return;
    rememberViewerSettings(patch);
  };
  return (
    <View style={{ gap: 24 }}>
      <SettingsSection title="Reading">
        <SettingsCard>
          <SettingsSelect
            label="PDF layout"
            hint="How a PDF without a layout saved for it opens. Column scrolls like paper; One page fits a page to the panel, with pinch zoom. The reader's own settings button changes this too, and each file keeps the layout it was last read in."
            value={values.pdfLayout}
            options={PDF_LAYOUT_OPTIONS}
            disabled={settings.saving}
            onValueChange={(pdfLayout: PdfLayout) => void savePreference({ pdfLayout })}
          />
          <SettingsSwitch
            label="Remember reading position"
            hint="Off opens every document at its first page and saves no page, zoom or sheet window. Pins and review marks are kept."
            value={values.rememberPosition}
            disabled={settings.saving}
            onValueChange={(rememberPosition: boolean) => void savePreference({ rememberPosition })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Agent turns">
        <SettingsCard>
          <SettingsSwitch
            label="Show changed documents after each turn"
            hint="A timeline card lists the documents whose modified time falls inside the turn, whoever changed them."
            value={values.turnCards}
            disabled={settings.saving}
            onValueChange={(turnCards: boolean) => void settings.save({ ...values, turnCards }, settings.revision)}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Documents">
        <SettingsCard>
          <SettingsSelect
            label="Open documents"
            hint="On a wide window. Side by side opens Documents next to the chat; Full view opens the standalone viewer. Auto picks side by side from 1,100 pt wide. A Documents panel already on screen always shows the document, and phones always use the standalone viewer."
            value={values.openDocuments ?? "auto"}
            options={OPEN_OPTIONS}
            disabled={settings.saving}
            onValueChange={(openDocuments: OpenPreference) => void saveOpenDocuments(openDocuments)}
          />
          <SettingsSwitch
            label="Color file types"
            hint="File icons take a color per type in Documents and turn cards. Off shows every icon in gray. Applies to every device on this host."
            value={values.kindColors}
            disabled={settings.saving}
            onValueChange={(kindColors: boolean) => void saveKindColors(kindColors)}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
