import type { SearchMatch, SearchNavigation } from "../shared/search";
import { activeInPart, Highlight } from "./highlight";
import { pageHighlights, type PageHighlight } from "./highlights";
import { layoutClass, zoomFor, type ViewerPosition } from "../shared/viewer-state";
import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { copyText, useToast } from "@getpaseo/plugin/client/react-native";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ActivityIndicator,
  Image,
  type ImageStyle,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  Text,
  View,
} from "react-native";
import { docPageRpc, docTextRpc, mediaChunkRpc, type DocPageOutput, type DocTextOutput } from "../shared/rpc";
import { type ImageAnimation, animationFormat, loadAnimation } from "./animation";
import {
  clampIndex,
  ESTIMATED_PAGE_HEIGHT_RATIO,
  fitSize,
  imageFitWidth,
  nextZoomStep,
  offsetsBefore,
  omittedImagesNote,
  pageAtOffset,
  pageRequests,
  pageTextNote,
  previousZoomStep,
  retryPage,
  stripItems,
  zoomedText,
  zoomGroupWidth,
  zoomLabel,
} from "./paging";
import { PageMap } from "./page-map";
import { PageNavigation } from "./page-navigation";
import { animationQueryKey, pageQueryKey, textQueryKey } from "./queries";
import { ViewerSettingsPanel } from "./settings-panel";
import { ErrorState, LoadingState, type Styles, ToolbarButton } from "./ui";
import { useFitWidth } from "./use-fit-width";
import { usePinchZoom } from "./use-pinch-zoom";
import { useViewerPreferences } from "./viewer-preferences";
import { NATIVE_MEDIA_REQUEST_BYTES, MEDIA_REQUEST_BYTES } from "./media";
import { TransferState } from "./transfer-state";

// How long the layout is given to settle after the pages are laid out again, and how long a zoom
// waits for its pages before the reader may move on.
const SETTLE_MS = 400;
const SETTLE_GRACE_MS = 3000;

type EncodedImage = Extract<DocPageOutput, { kind: "pdf" }>["image"];

export interface PageViewerProps {
  pageMap?: { compact: boolean; onClose(): void } | null;
  navigation?: SearchNavigation | null;
  searchMatches?: SearchMatch[];
  initialPosition?: ViewerPosition | null;
  onPositionChange?: (position: ViewerPosition) => void;
  workspaceId: string;
  path: string;
  revision: string;
  kind: "pdf" | "pptx" | "image";
  count: number;
  password?: string;
  animation?: ImageAnimation;
  theme: PluginTheme;
  styles: Styles;
  onActivePage?: (index: number) => void;
  // A narrow layout shows the screen's document tools in the reader's own toolbar row: this opens
  // them, and the panel is that row while it is open. Without them the reader keeps its own row.
  toolbarMore?: ReactNode;
  toolbarPanel?: ReactNode;
}

const NOUN = { pdf: "Page", pptx: "Slide", image: "Image" } as const;
const ZOOM_LABEL_WIDTH = 44;
// An icon button is its 14 pt icon plus 8 pt padding per side, or the control size if larger.
const ICON_BUTTON_WIDTH = 30;
const IMAGE_LABEL_SPACE = 28;

function dataUri(image: EncodedImage): string {
  return `data:${image.mimeType};base64,${image.data}`;
}

export function PageViewer({ workspaceId, path, revision, kind, count, password, animation, theme, styles, initialPosition, onPositionChange, navigation, searchMatches, pageMap, onActivePage, toolbarMore, toolbarPanel }: PageViewerProps) {
  const fetchPage = useRpc(docPageRpc);
  const fetchText = useRpc(docTextRpc);
  const fetchChunk = useRpc(mediaChunkRpc);
  const queryClient = useQueryClient();
  const toast = useToast();
  // A position saved here is dropped when the host is told not to keep reading positions.
  const preferences = useViewerPreferences();
  const initial = preferences.rememberPosition && initialPosition?.type === "page" ? initialPosition : null;
  const [index, setIndex] = useState(initial?.index ?? 0);
  const layout = layoutClass(styles.compact);
  const [zoom, setZoom] = useState(initial ? zoomFor(initial, layout) : 1);
  const [showText, setShowText] = useState(initial?.text ?? false);
  // A PDF reads as one column of pages by default, the way a paper is read; the toolbar switches to
  // one page at a time, which keeps the pinch zoom and fills the panel with a single page.
  const isPdf = kind === "pdf";
  const [continuous, setContinuous] = useState(isPdf ? (initial?.scroll ?? (preferences.pdfLayout === "column")) : true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // A PDF search result opens the page text without changing the remembered mode,
  // unless the match carries page boxes: then the page itself shows the highlight.
  const [searchText, setSearchText] = useState(false);
  const textMode = isPdf && (showText || searchText);
  const scrollMode = isPdf && continuous && !textMode;
  // A jump asks the continuous list to scroll to a page; scrolling itself only moves `index`.
  const jumpSerial = useRef(0);
  const [jump, setJump] = useState<{ index: number; serial: number } | null>(
    () => (isPdf && (initial?.scroll ?? true) && initial && initial.index > 0 ? { index: initial.index, serial: 0 } : null),
  );
  const goToPage = (target: number) => {
    const next = clampIndex(target, count);
    setIndex(next);
    if (isPdf) {
      jumpSerial.current += 1;
      setJump({ index: next, serial: jumpSerial.current });
    }
  };
  const navigationSerial = useRef<number | null>(null);
  useEffect(() => {
    if (navigation?.target.type !== "page") return;
    // Opening the same match again is a new serial, but a re-render is not another navigation.
    if (navigationSerial.current === navigation.serial) return;
    navigationSerial.current = navigation.serial;
    goToPage(navigation.target.index);
    if (isPdf) setSearchText(!navigation.boxes?.length);
  }, [navigation, isPdf, count]);
  const { contentWidth, contentHeight, requestWidth, onLayout } = useFitWidth(styles.gutter * 2, kind === "pptx" ? 1 : zoom);

  const active = clampIndex(index, count);
  const requests = pageRequests(active, count);

  // The toolbar's column switch: back to one page keeps the page being read, and the column starts
  // at it rather than at whatever page the last jump named.
  const showColumn = (next: boolean) => {
    setContinuous(next);
    setShowText(false);
    setSearchText(false);
    if (next && isPdf) {
      jumpSerial.current += 1;
      setJump({ index: clampIndex(index, count), serial: jumpSerial.current });
    }
  };
  // Settings replace the pages while they are open; closing them puts the reader back on its page.
  const closeSettings = () => {
    setSettingsOpen(false);
    if (isPdf) {
      jumpSerial.current += 1;
      setJump({ index: clampIndex(index, count), serial: jumpSerial.current });
    }
  };

  useEffect(() => { onActivePage?.(active); }, [active, onActivePage]);
  useEffect(() => {
    if (!preferences.rememberPosition) return;
    onPositionChange?.({ type: "page", index: active, zoom, text: showText, scroll: isPdf ? continuous : undefined, zooms: { [layout]: zoom } });
  }, [active, zoom, showText, layout, onPositionChange, isPdf, continuous, preferences.rememberPosition]);

  useEffect(() => {
    if (active !== index) setIndex(active);
  }, [active, index]);

  const pageKey = (target: number) => pageQueryKey(workspaceId, path, revision, target, requestWidth);
  const page = useQuery({
    queryKey: pageKey(active),
    queryFn: () => fetchPage({ workspaceId, path, password, index: active, maxWidth: requestWidth ?? undefined }),
    enabled: requestWidth !== null && requests.current !== null && !textMode && !scrollMode,
    placeholderData: (previous) => previous,
    staleTime: Infinity,
    retry: retryPage,
  });
  const pageText = useQuery({
    queryKey: textQueryKey(workspaceId, path, revision, active),
    queryFn: () => fetchText({ workspaceId, path, password, index: active }),
    enabled: textMode && requests.current !== null,
    placeholderData: (previous) => previous,
    staleTime: Infinity,
    retry: retryPage,
  });

  const animationMimeType = animation ? animationFormat(Platform.OS, animation.mimeType) : null;
  const [animationRequested, setAnimationRequested] = useState(true);
  const [animationProgress, setAnimationProgress] = useState({ loaded: 0, size: animation?.size ?? 0 });
  useEffect(() => { setAnimationRequested(true); setAnimationProgress({ loaded: 0, size: animation?.size ?? 0 }); }, [revision]);
  const motion = useQuery({
    queryKey: animationQueryKey(workspaceId, path, revision),
    queryFn: ({ signal }) => loadAnimation((range) => fetchChunk({ workspaceId, path, ...range, mimeType: animationMimeType ?? undefined }), revision, {
      signal,
      chunkBytes: Platform.OS === "web" ? MEDIA_REQUEST_BYTES : NATIVE_MEDIA_REQUEST_BYTES,
      onProgress: (progress) => { if (!signal.aborted) setAnimationProgress(progress); },
    }),
    enabled: animationMimeType !== null && animationRequested,
    staleTime: Infinity,
    retry: false,
  });

  useEffect(() => {
    const next = requests.prefetch;
    if (requestWidth === null || next === null || textMode || scrollMode) return;
    void queryClient.prefetchQuery({
      queryKey: pageKey(next),
      queryFn: () => fetchPage({ workspaceId, path, password, index: next, maxWidth: requestWidth }),
      staleTime: Infinity,
      retry: retryPage,
    });
  }, [queryClient, fetchPage, workspaceId, path, password, revision, requests.prefetch, requestWidth, textMode, scrollMode]);

  const noun = NOUN[kind];
  const paged = count > 1;
  const zoomable = !textMode && (page.data?.kind !== "pptx" || page.data.images.length + page.data.texts.length > 0);
  const shownText = pageText.data?.index === active ? pageText.data : undefined;
  const copyable = shownText && shownText.text.trim() !== "" ? shownText.text : null;
  const copyPageText = () => {
    if (copyable === null) return;
    copyText(copyable).then(
      () => toast.show("Page text copied"),
      () => toast.error("Could not copy the page text"),
    );
  };
  // The continuous list keeps its own scroll; pinch and pan stay with the one-page view.
  const { zoomTo, frameProps, outerProps, panProps, bodyProps } = usePinchZoom(zoom, setZoom, zoomable && page.data !== undefined && !scrollMode, styles.gutter);

  // Search matches on the page being shown; the selected one scrolls into view once per navigation,
  // measured from the rendered box itself so it works at any zoom.
  const highlights = kind === "pdf" ? pageHighlights(searchMatches ?? [], active, navigation ?? null) : undefined;
  const revealedNavigation = useRef(0);
  const revealMatch = (rect: { x: number; y: number }) => {
    const serial = navigation?.serial;
    if (serial === undefined || revealedNavigation.current === serial) return;
    revealedNavigation.current = serial;
    outerProps.ref.current?.scrollTo({ y: Math.max(0, rect.y - styles.gutter), animated: true });
    if (zoom > 1) panProps.ref.current?.scrollTo({ x: Math.max(0, rect.x - styles.gutter), animated: true });
  };

  const zoomButtons = textMode ? (
    <ToolbarButton
      theme={theme}
      styles={styles}
      icon="Copy"
      accessibilityLabel="Copy page text"
      disabled={copyable === null}
      onPress={copyPageText}
    />
  ) : (
    <>
      <ToolbarButton
        theme={theme}
        styles={styles}
        icon="ZoomOut"
        accessibilityLabel="Zoom out"
        disabled={!zoomable || zoom === 1}
        onPress={() => zoomTo(previousZoomStep(zoom))}
      />
      <View style={{ width: ZOOM_LABEL_WIDTH }}>
        <ToolbarButton
          theme={theme}
          styles={styles}
          label={zoomLabel(zoom)}
          accessibilityLabel="Fit to width"
          disabled={!zoomable || zoom === 1}
          onPress={() => zoomTo(1)}
        />
      </View>
      <ToolbarButton
        theme={theme}
        styles={styles}
        icon="ZoomIn"
        accessibilityLabel="Zoom in"
        disabled={!zoomable || zoom === nextZoomStep(zoom)}
        onPress={() => zoomTo(nextZoomStep(zoom))}
      />
    </>
  );
  const zoomGroup = (
    <View
      style={[
        styles.toolbarGroup,
        { width: zoomGroupWidth({ button: Math.max(ICON_BUTTON_WIDTH, styles.controlSize), label: ZOOM_LABEL_WIDTH, gap: styles.compact ? 4 : 8 }),
          gap: styles.compact ? 4 : 8, justifyContent: "flex-end" },
      ]}
    >
      {zoomButtons}
    </View>
  );
  const layoutButton = (
    <ToolbarButton
      theme={theme}
      styles={styles}
      icon="ChevronsUpDown"
      accessibilityLabel={continuous ? "Show one page at a time" : "Scroll the pages continuously"}
      variant="toggle"
      selected={continuous}
      onPress={() => showColumn(!continuous)}
    />
  );
  const textButton = (
    <ToolbarButton
      theme={theme}
      styles={styles}
      icon="FileText"
      accessibilityLabel={textMode ? "Show page image" : "Show page text"}
      variant="toggle"
      selected={textMode}
      onPress={() => { setShowText(!textMode); setSearchText(false); }}
    />
  );
  const settingsButton = (
    <ToolbarButton
      theme={theme}
      styles={styles}
      icon="Settings"
      accessibilityLabel={settingsOpen ? "Hide settings" : "Viewer settings"}
      variant="toggle"
      selected={settingsOpen}
      onPress={() => (settingsOpen ? closeSettings() : setSettingsOpen(true))}
    />
  );
  // A phone row keeps the page field, the layout and the settings; the screen's tools and the zoom
  // and text buttons wait behind More, so reading keeps the screen (one row, not three).
  const merged = toolbarMore !== undefined;

  if (pageMap && kind === "pdf" && count > 0) {
    return <PageMap workspaceId={workspaceId} path={path} password={password} revision={revision} count={count} active={active} compact={pageMap.compact}
      theme={theme} styles={styles} onClose={pageMap.onClose} onOpen={(target) => { goToPage(target); pageMap.onClose(); }} />;
  }

  return (
    <View style={styles.screen}>
      {count > 0 ? (
        <>
          <View style={[styles.toolbar, styles.compact ? { flexWrap: "wrap", rowGap: 4 } : null]}>
            {kind === "pdf" ? (
              <PageNavigation active={active} count={count} theme={theme} styles={styles} onChange={goToPage} />
            ) : paged ? (
              <PageStrip active={active} count={count} noun={noun} theme={theme} styles={styles} onChange={goToPage} />
            ) : null}
            <View style={styles.toolbarSpacer} />
            <View style={{ width: 16, alignItems: "center" }}>
              {(textMode ? pageText.isFetching : page.isFetching) ? <ActivityIndicator size="small" color={theme.colors.foregroundMuted} /> : null}
            </View>
            {styles.compact ? (
              <>
                {kind === "pdf" ? layoutButton : null}
                {settingsButton}
                {toolbarMore ?? null}
                {merged ? null : <>{kind === "pdf" ? textButton : null}{zoomGroup}</>}
              </>
            ) : (
              <>
                {/* Phones drop Reset to keep 44 pt targets on one row; Fit and the page map cover it. */}
                <ToolbarButton theme={theme} styles={styles} icon="RotateCcw" accessibilityLabel="Reset reading position"
                  onPress={() => { goToPage(0); setZoom(1); setShowText(false); setSearchText(false); }} />
                {kind === "pdf" ? <>{layoutButton}{textButton}</> : null}
                {zoomGroup}
                {settingsButton}
              </>
            )}
          </View>
          {styles.compact && toolbarPanel ? (
            <View style={[styles.toolbar, { flexWrap: "wrap", rowGap: 4 }]} accessibilityLabel="More actions">
              {toolbarPanel}
              <View style={[styles.toolbarGroup, { gap: 4, marginLeft: "auto" }]}>
                {kind === "pdf" ? textButton : null}
                {zoomButtons}
              </View>
            </View>
          ) : null}
        </>
      ) : null}
      {animationMimeType && motion.isFetching ? <TransferState compact theme={theme} styles={styles} title="Loading animation"
        loaded={animationProgress.loaded} size={animationProgress.size}
        onCancel={() => {
          setAnimationRequested(false);
          void queryClient.cancelQueries({ queryKey: animationQueryKey(workspaceId, path, revision) });
        }} /> : null}
      {animationMimeType && !motion.isFetching && !motion.data && (!animationRequested || motion.error) ? <View style={{ padding: styles.gutter, gap: 4 }}>
        {motion.error ? <Text style={styles.danger} accessibilityRole="alert">Could not load the animation. The first frame is still available.</Text> : null}
        <ToolbarButton theme={theme} styles={styles} label="Load animation" onPress={() => {
          if (animationRequested) void motion.refetch();
          else setAnimationRequested(true);
        }} />
      </View> : null}
      <View {...frameProps}>
        {settingsOpen ? (
          <ViewerSettingsPanel
            theme={theme}
            styles={styles}
            showLayout={isPdf}
            onClose={closeSettings}
            onLayoutChange={(layout) => showColumn(layout === "column")}
          />
        ) : count === 0 ? (
          <View style={{ padding: styles.gutter }}>
            <Text style={[styles.muted, { textAlign: "center" }]}>This document has no {noun.toLowerCase()}s</Text>
          </View>
        ) : textMode ? (
          <ScrollView {...outerProps} style={{ flex: 1 }} contentContainerStyle={{ padding: styles.gutter, paddingBottom: styles.gutter + styles.bottomInset, flexGrow: 1 }} onLayout={onLayout}>
            {pageText.error && !shownText ? (
              <ErrorState theme={theme} styles={styles} error={pageText.error} onRetry={() => void pageText.refetch()} />
            ) : !shownText ? (
              <LoadingState theme={theme} styles={styles} />
            ) : (
              <PageText page={shownText} width={contentWidth} styles={styles} theme={theme} query={navigation?.query}
                active={navigation?.target.type === "page" && navigation.target.index === active ? navigation : undefined}
                onReveal={(y) => outerProps.ref.current?.scrollTo({ y: Math.max(0, y - styles.gutter * 2), animated: true })} />
            )}
          </ScrollView>
        ) : scrollMode ? (
          // The column is laid out only once the panel has a width: pages then keep one width as they
          // load, instead of being laid out tiny and growing under the reader.
          <View style={{ flex: 1 }} onLayout={onLayout}>
            {contentWidth > 0 ? (
              <ContinuousPages
                workspaceId={workspaceId}
                path={path}
                password={password}
                revision={revision}
                count={count}
                contentWidth={contentWidth}
                contentHeight={contentHeight}
                requestWidth={requestWidth}
                zoom={zoom}
                jump={jump}
                theme={theme}
                styles={styles}
                searchMatches={searchMatches}
                navigation={navigation ?? null}
                onActivePage={setIndex}
              />
            ) : null}
          </View>
        ) : (
          <ScrollView {...outerProps} style={{ flex: 1 }} contentContainerStyle={{ padding: styles.gutter, paddingBottom: styles.gutter + styles.bottomInset, flexGrow: 1 }} onLayout={onLayout}>
            {page.error && !page.data ? (
              <ErrorState theme={theme} styles={styles} error={page.error} onRetry={() => void page.refetch()} />
            ) : !page.data ? (
              <LoadingState theme={theme} styles={styles} />
            ) : (
              <ScrollView {...panProps} horizontal showsHorizontalScrollIndicator={zoom > 1}>
                <View {...bodyProps}>
                  <PageBody page={page.data} animationUri={motion.data} contentWidth={contentWidth} contentHeight={contentHeight} zoom={zoom} theme={theme} styles={styles} noun={noun} query={navigation?.query}
                    active={navigation?.target.type === "page" && navigation.target.index === active ? navigation.start : undefined}
                    highlights={page.data.kind === "pdf" && page.data.index === active ? highlights : undefined}
                    onRevealMatch={navigation?.boxes?.length ? revealMatch : undefined} />
                </View>
              </ScrollView>
            )}
          </ScrollView>
        )}
      </View>
    </View>
  );
}

// The whole PDF as one scrolling column, the pages loaded as they come into view. A page not loaded
// yet keeps an A4-shaped place so the scroll stays steady and a jump lands near its page.
function ContinuousPages({
  workspaceId,
  path,
  password,
  revision,
  count,
  contentWidth,
  contentHeight,
  requestWidth,
  zoom,
  jump,
  theme,
  styles,
  searchMatches,
  navigation,
  onActivePage,
}: {
  workspaceId: string;
  path: string;
  password?: string;
  revision: string;
  count: number;
  contentWidth: number;
  contentHeight: number;
  requestWidth: number | null;
  zoom: number;
  jump: { index: number; serial: number } | null;
  theme: PluginTheme;
  styles: Styles;
  searchMatches?: SearchMatch[];
  navigation: SearchNavigation | null;
  onActivePage(index: number): void;
}) {
  const list = useRef<ScrollView>(null);
  const heights = useRef(new Map<number, number>());
  const pages = useMemo(() => Array.from({ length: count }, (_, index) => index), [count]);
  const gap = styles.gutter;
  const pageWidth = Math.max(1, Math.round(contentWidth * zoom));
  const frameHeight = contentHeight + gap * 2;
  const heightOf = useCallback(
    (index: number) => (heights.current.get(index) ?? Math.round(pageWidth * ESTIMATED_PAGE_HEIGHT_RATIO)) + gap,
    [pageWidth, gap],
  );
  // Only the pages around the one in view are rendered: a list that mounts every page at once would
  // ask the daemon to render the whole document at once.
  const [center, setCenter] = useState(() => clampIndex(jump?.index ?? 0, count));
  // The page being read, so a page above it that turns out another height can hold it in place.
  const visible = useRef(clampIndex(jump?.index ?? 0, count));
  const scrollY = useRef(0);
  const pendingShift = useRef(0);
  const shiftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // The navigation of the render that asked for a jump, read without making the effect run again.
  const latestNavigation = useRef(navigation);
  latestNavigation.current = navigation;

  const scrollToPage = useCallback((index: number) => {
    const y = Math.max(0, gap + offsetsBefore(clampIndex(index, count), count, heightOf));
    // The correction below moves the scroll by a difference, so it needs the offset the list is at
    // now. A scroll this component asks for has not come back as an event yet.
    scrollY.current = y;
    list.current?.scrollTo({ y, animated: false });
  }, [gap, count, heightOf]);

  // A zoom lays the pages out again, and a scroll that lands on a page half laid out would move the
  // reader off the page being read. While the layout settles the page is kept and the scroll is put
  // back on it.
  const settling = useRef(false);
  const settleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markSettling = useCallback((ms: number) => {
    settling.current = true;
    if (settleTimer.current !== null) clearTimeout(settleTimer.current);
    settleTimer.current = setTimeout(() => { settling.current = false; }, ms);
  }, []);

  // A page above the one in view that is taller or shorter than its placeholder would push the page
  // being read; the scroll moves by the same amount, so loading stays invisible.
  useEffect(() => () => { if (shiftTimer.current !== null) clearTimeout(shiftTimer.current); }, []);
  useEffect(() => () => { if (settleTimer.current !== null) clearTimeout(settleTimer.current); }, []);
  const measure = useCallback((index: number, height: number) => {
    const next = Math.round(height);
    if (next <= 0) return;
    const assumed = heights.current.get(index) ?? Math.round(pageWidth * ESTIMATED_PAGE_HEIGHT_RATIO);
    heights.current.set(index, next);
    if (settling.current) {
      // The pages are laid out again: the scroll goes back to the page being read.
      markSettling(SETTLE_MS);
      scrollToPage(visible.current);
      return;
    }
    if (next === assumed || index >= visible.current) return;
    pendingShift.current += next - assumed;
    if (shiftTimer.current !== null) return;
    shiftTimer.current = setTimeout(() => {
      shiftTimer.current = null;
      const delta = pendingShift.current;
      pendingShift.current = 0;
      if (delta === 0) return;
      const y = Math.max(0, scrollY.current + delta);
      scrollY.current = y;
      list.current?.scrollTo({ y, animated: false });
    }, 0);
  }, [pageWidth, markSettling, scrollToPage]);

  // Zooming changes every page's height, so the measurements from the old width go and the page in
  // view is scrolled back to after the pages lay themselves out again.
  const measuredWidth = useRef(0);
  useEffect(() => {
    if (measuredWidth.current === pageWidth) return;
    const first = measuredWidth.current === 0;
    measuredWidth.current = pageWidth;
    heights.current.clear();
    // A correction queued against the old heights no longer holds: the difference it measured is
    // gone with them, and applying it would move the scroll off the page being read.
    pendingShift.current = 0;
    if (shiftTimer.current !== null) {
      clearTimeout(shiftTimer.current);
      shiftTimer.current = null;
    }
    // The pages are laid out again at the new width. Until they are, the reader stays on the page
    // it was reading, so a zoom never sends it back a page.
    markSettling(SETTLE_GRACE_MS);
    if (first) return;
    const timer = setTimeout(() => scrollToPage(visible.current), 0);
    return () => clearTimeout(timer);
  }, [pageWidth, count, scrollToPage, markSettling]);

  useEffect(() => {
    if (!jump || pageWidth <= 0 || count === 0) return;
    const target = clampIndex(jump.index, count);
    visible.current = target;
    setCenter(target);
    // A page already laid out scrolls to the selected match itself; otherwise stand at its top and
    // let the page scroll to the match once its height is known.
    const nav = latestNavigation.current;
    const matched = nav?.target.type === "page" && nav.target.index === target && (nav.boxes?.length ?? 0) > 0;
    if (matched && heights.current.has(target)) return;
    const timer = setTimeout(() => scrollToPage(target), 0);
    return () => clearTimeout(timer);
  }, [jump, pageWidth, count, scrollToPage]);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const y = event.nativeEvent.contentOffset.y;
    scrollY.current = y;
    if (frameHeight <= 1) return;
    // While the pages are laid out again, the page being read is kept: a scroll over pages that
    // are half laid out is not the reader moving.
    if (settling.current) return;
    const index = pageAtOffset(y, frameHeight, count, heightOf);
    if (index === visible.current) return;
    visible.current = index;
    setCenter(index);
    onActivePage(index);
  };

  // A search match deep in a page scrolls to the match itself, not just to the top of its page.
  const revealMatch = useCallback((index: number, ratioY: number, height: number) => {
    const top = gap + offsetsBefore(index, count, heightOf);
    list.current?.scrollTo({ y: Math.max(0, top + ratioY * height - frameHeight * 0.3), animated: true });
  }, [gap, count, heightOf, frameHeight]);

  return (
    <ScrollView
      horizontal
      scrollEnabled={zoom > 1}
      showsHorizontalScrollIndicator={zoom > 1}
      style={{ flex: 1 }}
      contentContainerStyle={frameHeight > 0 ? { height: frameHeight } : undefined}
    >
      <View style={{ width: pageWidth + gap * 2, height: frameHeight > 0 ? frameHeight : undefined, flex: frameHeight > 0 ? undefined : 1 }}>
        {/* Every page keeps its place, so the column is as long as the document and a page never
            moves the pages around it: only the ones in view ask the daemon for their image. */}
        <ScrollView
          ref={list}
          style={{ flex: 1 }}
          scrollEventThrottle={16}
          onScroll={onScroll}
          contentContainerStyle={{ paddingHorizontal: gap, paddingTop: gap, paddingBottom: styles.bottomInset + gap }}
        >
          {pages.map((index) => (
            <ContinuousPage
              key={index}
              workspaceId={workspaceId}
              path={path}
              password={password}
              revision={revision}
              index={index}
              contentWidth={contentWidth}
              contentHeight={contentHeight}
              requestWidth={requestWidth}
              zoom={zoom}
              gap={gap}
              theme={theme}
              styles={styles}
              searchMatches={searchMatches}
              navigation={navigation}
              onMeasure={measure}
              onRevealMatch={revealMatch}
              renderPage={Math.abs(index - center) <= 2}
            />
          ))}
        </ScrollView>
      </View>
    </ScrollView>
  );
}

const ContinuousPage = memo(function ContinuousPage({
  workspaceId,
  path,
  password,
  revision,
  index,
  contentWidth,
  contentHeight,
  requestWidth,
  zoom,
  gap,
  theme,
  styles,
  searchMatches,
  navigation,
  onMeasure,
  onRevealMatch,
  renderPage,
}: {
  workspaceId: string;
  path: string;
  password?: string;
  revision: string;
  index: number;
  contentWidth: number;
  contentHeight: number;
  requestWidth: number | null;
  zoom: number;
  gap: number;
  theme: PluginTheme;
  styles: Styles;
  searchMatches?: SearchMatch[];
  navigation: SearchNavigation | null;
  onMeasure(index: number, height: number): void;
  onRevealMatch(index: number, ratioY: number, height: number): void;
  renderPage: boolean;
}) {
  const fetchPage = useRpc(docPageRpc);
  const page = useQuery({
    queryKey: pageQueryKey(workspaceId, path, revision, index, requestWidth),
    queryFn: () => fetchPage({ workspaceId, path, password, index, maxWidth: requestWidth ?? undefined }),
    enabled: requestWidth !== null && renderPage,
    staleTime: Infinity,
    retry: retryPage,
  });
  const highlights = useMemo(
    () => (searchMatches?.length ? pageHighlights(searchMatches, index, navigation) : undefined),
    [searchMatches, navigation, index],
  );
  // The selected match on this page, scrolled into view once the page has its height.
  const match = navigation?.target.type === "page" && navigation.target.index === index && navigation.boxes?.length ? navigation.boxes[0]! : null;
  const revealed = useRef<number | null>(null);
  const measured = useRef(0);
  const revealMatchOnPage = () => {
    const serial = navigation?.serial;
    if (!match || serial === undefined || revealed.current === serial || measured.current <= 0) return;
    revealed.current = serial;
    onRevealMatch(index, match.y, measured.current);
  };
  const measurePage = (height: number) => {
    measured.current = height;
    onMeasure(index, height);
    revealMatchOnPage();
  };
  // An already measured page keeps its height when the next match is opened on it.
  useEffect(revealMatchOnPage, [navigation?.serial, match, index]);
  const width = Math.max(1, Math.round(contentWidth * zoom));
  if (page.data) {
    return (
      <View style={{ width, marginBottom: gap }} onLayout={(event) => measurePage(event.nativeEvent.layout.height)}>
        <PageBody page={page.data} contentWidth={contentWidth} contentHeight={contentHeight} zoom={zoom}
          theme={theme} styles={styles} noun="Page" highlights={highlights} />
      </View>
    );
  }
  if (!renderPage) {
    // Far from the page in view: only its place is kept, without asking the daemon to render it.
    return (
      <View style={{ width, height: Math.round(width * ESTIMATED_PAGE_HEIGHT_RATIO), marginBottom: gap, borderWidth: 1, borderColor: theme.colors.border }}
        onLayout={(event) => onMeasure(index, event.nativeEvent.layout.height)}
      />
    );
  }
  // The page is still being rendered on the daemon: keep its place with the page number, and let the
  // reader retry a page that failed instead of reloading the document.
  return (
    <View
      style={{ width, height: Math.round(width * ESTIMATED_PAGE_HEIGHT_RATIO), marginBottom: gap, padding: 8, borderWidth: 1, borderColor: theme.colors.border, backgroundColor: theme.colors.surface1, alignItems: "center", justifyContent: "center", gap: 6 }}
      onLayout={(event) => onMeasure(index, event.nativeEvent.layout.height)}
    >
      {page.error ? (
        <Text style={[styles.muted, { textAlign: "center" }]} numberOfLines={3} onPress={() => void page.refetch()}>
          Page {index + 1} could not load. Tap to retry.
        </Text>
      ) : (
        <>
          <ActivityIndicator size="small" color={theme.colors.foregroundMuted} />
          <Text style={styles.label}>Page {index + 1}</Text>
        </>
      )}
    </View>
  );
});

// Phones show `< n / N >`. Wider layouts keep the page chips between previous and next, and scroll the
// current chip into view.
function PageStrip({ active, count, noun, theme, styles, onChange }: {
  active: number; count: number; noun: string; theme: PluginTheme; styles: Styles; onChange(index: number): void;
}) {
  const strip = useRef<ScrollView>(null);
  const offsets = useRef(new Map<number, number>());
  const reveal = (x: number | undefined) => { if (x !== undefined) strip.current?.scrollTo({ x: Math.max(0, x - 48), animated: true }); };
  useEffect(() => { reveal(offsets.current.get(active)); }, [active]);
  const label = `${active + 1} / ${count}`;
  const lower = noun.toLowerCase();
  const previous = <ToolbarButton theme={theme} styles={styles} icon="ChevronLeft" accessibilityLabel={`Previous ${lower}`} disabled={active === 0} onPress={() => onChange(active - 1)} />;
  const next = <ToolbarButton theme={theme} styles={styles} icon="ChevronRight" accessibilityLabel={`Next ${lower}`} disabled={active >= count - 1} onPress={() => onChange(active + 1)} />;
  if (styles.compact) {
    return (
      <View style={[styles.toolbarGroup, { gap: 4 }]}>
        {previous}
        <View style={{ minWidth: 44, alignItems: "center" }}><Text style={[styles.label, { color: theme.colors.foreground }]}>{label}</Text></View>
        {next}
      </View>
    );
  }
  return (
    <>
      <View style={[styles.toolbarGroup, { flexShrink: 1, minWidth: 0, gap: 4 }]}>
        {previous}
        <ScrollView ref={strip} horizontal showsHorizontalScrollIndicator={false} style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 4, alignItems: "center" }}>
          {stripItems(active, count).map((item) =>
            item.type === "gap" ? (
              <Text key={`gap-${item.after}`} style={styles.label}>
                ...
              </Text>
            ) : (
              <View key={item.index} onLayout={(event: LayoutChangeEvent) => {
                offsets.current.set(item.index, event.nativeEvent.layout.x);
                if (item.index === active) reveal(event.nativeEvent.layout.x);
              }}>
                <ToolbarButton theme={theme} styles={styles} label={String(item.index + 1)} accessibilityLabel={`${noun} ${item.index + 1}`}
                  variant="toggle" selected={item.index === active} onPress={() => onChange(item.index)} />
              </View>
            ),
          )}
        </ScrollView>
        {next}
      </View>
      <Text style={styles.label}>{label}</Text>
    </>
  );
}

// The text is split at the line holding the selected match, so its offset can be measured
// and scrolled into view; nested Text spans report no layout of their own.
function PageText({ page, width, styles, theme, query, active, onReveal }: {
  page: DocTextOutput; width: number; styles: Styles; theme: PluginTheme; query?: string; active?: SearchNavigation; onReveal(y: number): void;
}) {
  const note = pageTextNote(page);
  const start = active && active.start < page.text.length ? active.start : undefined;
  const lineStart = start === undefined ? page.text.length : page.text.lastIndexOf("\n", start) + 1;
  const offsets = useRef({ root: 0, body: 0 });
  const revealed = useRef(-1);
  const reveal = (y: number) => {
    if (!active || revealed.current === active.serial) return;
    revealed.current = active.serial;
    onReveal(offsets.current.root + offsets.current.body + y);
  };
  return (
    <View style={{ gap: 12, maxWidth: width }} onLayout={(event) => { offsets.current.root = event.nativeEvent.layout.y; }}>
      {note ? <Text style={styles.muted}>{note}</Text> : null}
      {page.text.trim() === "" ? null : (
        <View onLayout={(event) => { offsets.current.body = event.nativeEvent.layout.y; }}>
          {lineStart > 0 ? (
            <Text style={styles.content} selectable>
              <Highlight text={page.text.slice(0, lineStart)} query={query} theme={theme} />
            </Text>
          ) : null}
          {start !== undefined ? (
            <Text key={active!.serial} style={styles.content} selectable onLayout={(event) => reveal(event.nativeEvent.layout.y)}>
              <Highlight text={page.text.slice(lineStart)} query={query} theme={theme} active={start - lineStart} />
            </Text>
          ) : null}
        </View>
      )}
    </View>
  );
}

const PageBody = memo(function PageBody({
  page,
  animationUri,
  contentWidth,
  contentHeight,
  zoom,
  theme,
  styles,
  noun,
  query,
  active,
  highlights,
  onRevealMatch,
}: {
  page: DocPageOutput;
  animationUri?: string;
  contentWidth: number;
  contentHeight: number;
  zoom: number;
  theme: PluginTheme;
  styles: Styles;
  noun: string;
  query?: string;
  active?: number;
  highlights?: PageHighlight[];
  onRevealMatch?: (rect: { x: number; y: number }) => void;
}) {
  const zoomed = (width: number) => Math.round(width * zoom);
  if (page.kind === "pdf") {
    const frame = fitSize(zoomed(contentWidth), page.image);
    if (frame.width === 0) return null;
    return (
      <View style={[frame, { position: "relative", borderWidth: 1, borderColor: theme.colors.border }]}>
        <Image source={{ uri: dataUri(page.image) }} style={frame} resizeMode="contain" accessibilityLabel={`${noun} ${page.index + 1}`} />
        {(highlights ?? []).map((highlight, index) =>
          highlight.boxes.map((box, line) => (
            <View
              key={`${index}-${line}`}
              pointerEvents="none"
              accessibilityLabel={highlight.selected ? "Current match on page" : "Match on page"}
              onLayout={highlight.selected && line === 0 ? (event: LayoutChangeEvent) => onRevealMatch?.({ x: event.nativeEvent.layout.x, y: event.nativeEvent.layout.y }) : undefined}
              style={{
                position: "absolute",
                left: box.x * frame.width,
                top: box.y * frame.height,
                width: box.width * frame.width,
                height: box.height * frame.height,
                backgroundColor: theme.colors.accent,
                opacity: highlight.selected ? 0.45 : 0.28,
              }}
            />
          )),
        )}
        {/* The current match also gets a solid outline, so it stands out from the other matches. */}
        {(highlights ?? []).filter((highlight) => highlight.selected).map((highlight, index) =>
          highlight.boxes.map((box, line) => (
            <View key={`current-${index}-${line}`} pointerEvents="none" style={{
              position: "absolute",
              left: box.x * frame.width - 2,
              top: box.y * frame.height - 2,
              width: box.width * frame.width + 4,
              height: box.height * frame.height + 4,
              borderWidth: 2,
              borderRadius: 2,
              borderColor: theme.colors.accent,
            }} />
          )),
        )}
      </View>
    );
  }
  if (page.kind === "pptx") {
    const omitted = omittedImagesNote(page.omittedImages);
    const widths = page.images.map((image) => zoomed(Math.min(contentWidth, image.width)));
    const textStyle = zoomedText(styles.content, contentWidth, zoom);
    return (
      <View style={{ gap: 16 * zoom, width: Math.max(contentWidth, textStyle.maxWidth, ...widths) }}>
        {page.texts.length === 0 && page.images.length === 0 ? (
          <Text style={styles.muted}>This slide has no text or images</Text>
        ) : null}
        {page.texts.map((text, position) => (
          <Text
            key={`text-${position}`}
            style={[styles.content, textStyle, position === 0 ? { fontWeight: "500" } : null]}
            selectable
          >
            <Highlight text={text} query={query} theme={theme} active={activeInPart(page.texts, position, active)} />
          </Text>
        ))}
        {page.images.map((image, position) => (
          <FittedImage
            key={`image-${position}`}
            image={image}
            width={widths[position]!}
            label={`Slide ${page.index + 1} image ${position + 1}`}
          />
        ))}
        {omitted ? <Text style={styles.muted}>{omitted}</Text> : null}
      </View>
    );
  }
  const source = { width: page.sourceWidth, height: page.sourceHeight };
  const width = zoomed(imageFitWidth({ panelWidth: contentWidth, panelHeight: contentHeight - IMAGE_LABEL_SPACE - styles.bottomInset, source }));
  return (
    <View style={{ alignItems: "center", gap: 8, width: Math.max(contentWidth, width) }}>
      <FittedImage image={page.image} uri={animationUri} width={width} label="Image" />
      <Text style={[styles.label, { color: theme.colors.foregroundMuted }]}>
        {page.sourceWidth} x {page.sourceHeight}
      </Text>
    </View>
  );
});

function FittedImage({
  image,
  uri,
  width,
  label,
  style,
}: {
  image: EncodedImage;
  uri?: string;
  width: number;
  label: string;
  style?: ImageStyle;
}) {
  const size = fitSize(width, image);
  if (size.width === 0) return null;
  return <Image source={{ uri: uri ?? dataUri(image) }} style={[size, style]} resizeMode="contain" accessibilityLabel={label} />;
}
