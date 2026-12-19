import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  ScrollView,
  View,
  TextInput,
  FlatList,
  Keyboard,
  AppState,
  Platform,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { FontAwesome6 } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { IconSize, Spacing, getTagColor } from '@/constants/theme';
import Toast from 'react-native-toast-message';
import { unifiedStorageService } from '@/services/local-storage';
import { parseLocalDate, ticketDateTimestamp } from '@/utils/dateParser';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
import { PressableScale, MotionModal } from '@/components/Motion';
import { Card, Chip, EmptyState, TicketListSkeleton } from '@/components/ui';
import { matchesTicketFilters, shouldRefreshSearchOnFocus } from '@/services/local-storage/ticket-filter';
import { createStyles } from './styles';

interface Ticket {
  id: string;
  title: string;
  ocrText: string | null;
  location: string | null;
  ticketDate: string | null;
  isPrivate?: boolean;
  images: Array<{
    id: string;
    url: string;
    thumbnailUrl: string;
  }>;
  tags: Array<{ id: string; name: string }>;
  collection?: { id: string; name: string };
}

interface Tag {
  id: string;
  name: string;
}

interface Collection {
  id: string;
  name: string;
}

type SortBy = 'relevance' | 'newest' | 'oldest';

export default function SearchScreen() {
  const { t } = useI18n();
  const SORT_OPTIONS: Array<{ value: SortBy; label: string }> = [
    { value: 'relevance', label: t("相关度优先") },
    { value: 'newest', label: t("时间倒序（最新）") },
    { value: 'oldest', label: t("时间正序（最早）") },
  ];
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const [keyboardShown, setKeyboardShown] = useState(() => Keyboard.isVisible());

  // 底部安全区仅由列表补一次；键盘事件时机与 Screen 保持一致。
  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSubscription = Keyboard.addListener(showEvent, () => setKeyboardShown(true));
    const hideSubscription = Keyboard.addListener(hideEvent, () => setKeyboardShown(false));
    return () => {
      showSubscription.remove();
      hideSubscription.remove();
    };
  }, []);

  // 搜索状态
  const [searchText, setSearchText] = useState('');
  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<Ticket[]>([]);
  const [hasSearched, setHasSearched] = useState(false);

  // 筛选状态
  const [selectedTagId, setSelectedTagId] = useState<string | null>(null);
  const [selectedCollectionId, setSelectedCollectionId] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<SortBy>('relevance');

  // 筛选选项
  const [tags, setTags] = useState<Tag[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);

  // 弹窗状态
  const [showTagModal, setShowTagModal] = useState(false);
  const [showCollectionModal, setShowCollectionModal] = useState(false);
  const [showSortModal, setShowSortModal] = useState(false);

  // 搜索请求序号，用于丢弃过期的搜索响应
  const searchRequestRef = useRef(0);

  // 加载筛选选项
  const loadFilterOptions = useCallback(async () => {
    try {
      const [localTags, localCollections] = await Promise.all([
        unifiedStorageService.getTags(),
        unifiedStorageService.getCollections(),
      ]);
      setTags(localTags.map(tag => ({ id: tag.id, name: tag.name })));
      setCollections(localCollections.map(collection => ({ id: collection.id, name: collection.name })));
    } catch (error) {
      console.error('加载筛选选项失败:', error);
    }
  }, []);

  // 执行搜索
  const handleSearch = useCallback(async () => {
    const keyword = searchText.trim();
    if (!keyword && !selectedTagId && !selectedCollectionId) {
      Toast.show({ type: 'error', text1: t("请输入搜索关键词或选择筛选条件") });
      return;
    }

    setIsSearching(true);
    setHasSearched(true);
    Keyboard.dismiss();
    const requestId = ++searchRequestRef.current;

    try {
      const candidates = keyword
        ? await unifiedStorageService.searchTickets(keyword)
        : await unifiedStorageService.getTickets({ sortBy: sortBy === 'oldest' ? 'oldest' : 'newest' });
      if (requestId !== searchRequestRef.current) return;
      // 结果直接由索引项构造：标签、合集与缩略图索引里都有，
      // 不再为每条候选单独读盘（原先是 N+1，结果越多越慢）。
      const visibleResults: Ticket[] = candidates
        .map((item): Ticket | null => {
          const tagRefs = item.tagRefs ?? [];
          if (!matchesTicketFilters(item, { tagId: selectedTagId, collectionId: selectedCollectionId })) return null;
          const collection = item.collectionId
            ? { id: item.collectionId, name: item.collectionName || '' }
            : undefined;
          const thumbnailUri = item.isPrivate || !item.thumbnailPath
            ? null
            : unifiedStorageService.getTicketImageUri(item.id, item.thumbnailPath);

          return {
            id: item.id,
            title: item.title,
            ocrText: null,
            location: null,
            ticketDate: item.ticketDate ?? null,
            isPrivate: item.isPrivate,
            images: thumbnailUri
              ? [{ id: '0', url: thumbnailUri, thumbnailUrl: thumbnailUri }]
              : [],
            tags: tagRefs.map(ref => ({ id: ref.id, name: ref.name })),
            ...(collection ? { collection } : {}),
          };
        })
        .filter((ticket): ticket is Ticket => ticket !== null);
      if (requestId !== searchRequestRef.current) return;
      if (sortBy !== 'relevance') {
        visibleResults.sort((a, b) => {
          const left = ticketDateTimestamp(a.ticketDate);
          const right = ticketDateTimestamp(b.ticketDate);
          if (left === null && right === null) return 0;
          if (left === null) return 1;
          if (right === null) return -1;
          return sortBy === 'oldest' ? left - right : right - left;
        });
      }
      setSearchResults(visibleResults);
    } catch (error) {
      if (requestId !== searchRequestRef.current) return;
      console.error('搜索失败:', error);
      Toast.show({ type: 'error', text1: t("搜索失败"), text2: t("请稍后重试") });
    } finally {
      if (requestId === searchRequestRef.current) {
        setIsSearching(false);
      }
    }
  }, [searchText, selectedTagId, selectedCollectionId, sortBy, t]);

  // 清除筛选
  const clearFilters = () => {
    searchRequestRef.current += 1;
    setIsSearching(false);
    setSelectedTagId(null);
    setSelectedCollectionId(null);
    setSortBy('relevance');
    setSearchText('');
    setSearchResults([]);
    setHasSearched(false);
  };

  // 点击票据
  const handleTicketPress = (ticketId: string) => {
    router.push('/ticket-detail', { id: ticketId });
  };

  // 格式化日期
  const formatDate = (dateStr: string | null) => {
    if (!dateStr) return '';
    const date = parseLocalDate(dateStr);
    if (!date) return '';
    return `${date.getMonth() + 1}/${date.getDate()}`;
  };

  // 渲染搜索结果
  const renderResultItem = ({ item }: { item: Ticket }) => (
    <Card
      padding={Spacing.sm}
      style={styles.resultCard}
      onPress={() => handleTicketPress(item.id)}
      accessibilityLabel={item.title}
    >
      {item.images[0] && !item.isPrivate && (
        <Image source={{ uri: item.images[0].thumbnailUrl }} style={styles.resultThumbnail} contentFit="cover" />
      )}
      <View style={styles.resultContent}>
        <ThemedText variant="bodyMedium" color={theme.textPrimary} numberOfLines={1}>{item.title}</ThemedText>
        <View style={styles.resultMeta}>
          {item.ticketDate && (
            <ThemedText variant="caption" color={theme.textMuted}>{formatDate(item.ticketDate)}</ThemedText>
          )}
          {item.tags.length > 0 && (
            <Chip label={item.tags[0].name} color={getTagColor(item.tags[0].name)} />
          )}
        </View>
      </View>
      <FontAwesome6 name="chevron-right" size={IconSize.xs} color={theme.textMuted} />
    </Card>
  );

  const renderPickerItem = (key: string, label: string, active: boolean, onPress: () => void) => (
    <PressableScale
      key={key}
      style={[styles.pickerItem, active && styles.pickerItemActive]}
      onPress={onPress}
      pressedScale={0.99}
      accessibilityRole="button"
      accessibilityState={{ selected: active }}
      accessibilityLabel={label}
    >
      <ThemedText variant="body" color={active ? theme.accent : theme.textPrimary}>{label}</ThemedText>
    </PressableScale>
  );

  // 初始化加载筛选选项
  React.useEffect(() => {
    loadFilterOptions();
  }, [loadFilterOptions]);

  // 用 ref 读取最新查询条件，同时保持 focus 回调稳定；否则每次输入都会触发聚焦刷新。
  const searchTextRef = useRef(searchText);
  const hasSearchedRef = useRef(hasSearched);
  const filterSelectionRef = useRef({ tagId: selectedTagId, collectionId: selectedCollectionId });
  const handleSearchRef = useRef(handleSearch);
  searchTextRef.current = searchText;
  hasSearchedRef.current = hasSearched;
  filterSelectionRef.current = { tagId: selectedTagId, collectionId: selectedCollectionId };
  handleSearchRef.current = handleSearch;

  // 切换排序方式后立即按新顺序重查，避免“相关度”等选项看起来没有生效。
  const sortByRef = useRef(sortBy);
  useEffect(() => {
    if (sortByRef.current === sortBy) return;
    sortByRef.current = sortBy;
    if (hasSearchedRef.current && searchTextRef.current.trim()) {
      void handleSearchRef.current();
    }
  }, [sortBy]);

  // 从详情页编辑/删除后返回时静默重查；handleSearch 内部有序号保护，旧响应不会覆盖新结果。
  useFocusEffect(useCallback(() => {
    if (shouldRefreshSearchOnFocus(
      hasSearchedRef.current,
      searchTextRef.current,
      filterSelectionRef.current,
    )) {
      void handleSearchRef.current();
    }
  }, []));

  // 隐私会话切后台即锁定：清空结果并在回到前台时按当前条件重新搜索，
  // 避免已解锁私密票据的标题残留在屏幕上
  useEffect(() => {
    const unsubscribe = subscribePrivacySession(unlocked => {
      if (!unlocked) {
        searchRequestRef.current += 1;
        setIsSearching(false);
        setSearchResults([]);
      }
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        if (hasSearched) handleSearch();
      } else {
        setSearchResults([]);
      }
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, [hasSearched, handleSearch]);

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top', 'left', 'right']}
    >
      <AppHeader title={t("搜索票据")} />

      <FlatList
        data={searchResults}
        renderItem={renderResultItem}
        keyExtractor={item => item.id}
        contentContainerStyle={[
          styles.scrollContent,
          styles.resultList,
          { paddingBottom: styles.scrollContent.paddingBottom + (keyboardShown ? 0 : insets.bottom) },
        ]}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <>
            {/* 搜索框 */}
            <View style={styles.searchSection}>
              <View style={styles.searchRow}>
                <View style={styles.searchInputContainer}>
                  <FontAwesome6 name="magnifying-glass" size={IconSize.sm} color={theme.textMuted} />
                  <TextInput
                    style={styles.searchInput}
                    placeholder={t("搜索票据标题、内容...")}
                    placeholderTextColor={theme.textMuted}
                    value={searchText}
                    onChangeText={setSearchText}
                    onSubmitEditing={handleSearch}
                    returnKeyType="search"
                  />
                  {searchText.length > 0 && (
                    <PressableScale onPress={() => setSearchText('')} accessibilityRole="button" accessibilityLabel={t("清除搜索")} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
                      <FontAwesome6 name="xmark" size={IconSize.sm} color={theme.textMuted} />
                    </PressableScale>
                  )}
                </View>
                <PressableScale style={styles.searchBtn} onPress={handleSearch} accessibilityRole="button" accessibilityLabel={t("搜索")}>
                  <ThemedText variant="smallMedium" color={theme.onAccent}>{t("搜索")}</ThemedText>
                </PressableScale>
              </View>
            </View>

            {/* 筛选区域 */}
            <View style={styles.filterSection}>
              <View style={styles.filterRow}>
                <PressableScale
                  style={[styles.filterBtn, selectedTagId && styles.filterBtnActive]}
                  onPress={() => setShowTagModal(true)}
                  accessibilityRole="button"
                  accessibilityLabel={t("标签")}
                >
                  <FontAwesome6 name="tag" size={IconSize.xs} color={selectedTagId ? theme.accent : theme.textSecondary} />
                  <ThemedText variant="small" color={selectedTagId ? theme.accent : theme.textSecondary}>
                    {selectedTagId ? tags.find(tag => tag.id === selectedTagId)?.name : t("标签")}
                  </ThemedText>
                </PressableScale>

                <PressableScale
                  style={[styles.filterBtn, selectedCollectionId && styles.filterBtnActive]}
                  onPress={() => setShowCollectionModal(true)}
                  accessibilityRole="button"
                  accessibilityLabel={t("合集")}
                >
                  <FontAwesome6 name="folder" size={IconSize.xs} color={selectedCollectionId ? theme.accent : theme.textSecondary} />
                  <ThemedText variant="small" color={selectedCollectionId ? theme.accent : theme.textSecondary}>
                    {selectedCollectionId ? collections.find(c => c.id === selectedCollectionId)?.name : t("合集")}
                  </ThemedText>
                </PressableScale>

                <PressableScale style={styles.filterBtn} onPress={() => setShowSortModal(true)} accessibilityRole="button" accessibilityLabel={t("排序方式")}>
                  <FontAwesome6 name="arrow-down-short-wide" size={IconSize.xs} color={theme.textSecondary} />
                  <ThemedText variant="small" color={theme.textSecondary}>
                    {sortBy === 'relevance' ? t("相关度") : sortBy === 'newest' ? t("最新") : t("最早")}
                  </ThemedText>
                </PressableScale>

                {(selectedTagId || selectedCollectionId || searchText) && (
                  <PressableScale style={styles.clearBtn} onPress={clearFilters} accessibilityRole="button" accessibilityLabel={t("清除筛选")}>
                    <FontAwesome6 name="rotate-left" size={IconSize.xs} color={theme.textMuted} />
                  </PressableScale>
                )}
              </View>
            </View>

            {/* 搜索结果标题 */}
            {hasSearched && (
              <View style={styles.resultsSection}>
                <View style={styles.resultsHeader}>
                  <ThemedText variant="bodyMedium" color={theme.textPrimary}>{t("搜索结果")}</ThemedText>
                  <ThemedText variant="small" color={theme.textMuted}>{t("共 {count} 张", { count: searchResults.length })}</ThemedText>
                </View>
              </View>
            )}
          </>
        }
        ListEmptyComponent={
          isSearching ? (
            <TicketListSkeleton count={4} />
          ) : hasSearched ? (
            <EmptyState
              icon="magnifying-glass"
              title={t("未找到匹配的票据")}
              description={t("请尝试其他关键词或筛选条件")}
              actionLabel={(searchText || selectedTagId || selectedCollectionId) ? t("清除筛选") : undefined}
              onAction={(searchText || selectedTagId || selectedCollectionId) ? clearFilters : undefined}
            />
          ) : (
            <EmptyState
              icon="magnifying-glass"
              title={t("输入关键词开始搜索")}
              description={t("可搜索票据标题、OCR识别内容")}
            />
          )
        }
      />

      {/* 标签筛选弹窗 */}
      <MotionModal
        visible={showTagModal}
        onRequestClose={() => setShowTagModal(false)}
        panelStyle={[styles.pickerModal, { backgroundColor: theme.surfaceRaised }]}
      >
        <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("选择标签")}</ThemedText>
        <ScrollView showsVerticalScrollIndicator={false}>
          {renderPickerItem('all-tags', t("全部标签"), !selectedTagId, () => { setSelectedTagId(null); setShowTagModal(false); })}
          {tags.map(tag => renderPickerItem(tag.id, tag.name, selectedTagId === tag.id, () => { setSelectedTagId(tag.id); setShowTagModal(false); }))}
        </ScrollView>
      </MotionModal>

      {/* 合集筛选弹窗 */}
      <MotionModal
        visible={showCollectionModal}
        onRequestClose={() => setShowCollectionModal(false)}
        panelStyle={[styles.pickerModal, { backgroundColor: theme.surfaceRaised }]}
      >
        <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("选择合集")}</ThemedText>
        <ScrollView showsVerticalScrollIndicator={false}>
          {renderPickerItem('all-collections', t("全部合集"), !selectedCollectionId, () => { setSelectedCollectionId(null); setShowCollectionModal(false); })}
          {collections.map(collection => renderPickerItem(collection.id, collection.name, selectedCollectionId === collection.id, () => { setSelectedCollectionId(collection.id); setShowCollectionModal(false); }))}
        </ScrollView>
      </MotionModal>

      {/* 排序弹窗 */}
      <MotionModal
        visible={showSortModal}
        onRequestClose={() => setShowSortModal(false)}
        panelStyle={[styles.pickerModal, { backgroundColor: theme.surfaceRaised }]}
      >
        <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("排序方式")}</ThemedText>
        <View>
          {SORT_OPTIONS.map(item => renderPickerItem(item.value, item.label, sortBy === item.value, () => { setSortBy(item.value); setShowSortModal(false); }))}
        </View>
      </MotionModal>
    </Screen>
  );
}
