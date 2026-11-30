import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  TextInput,
  ActivityIndicator,
  FlatList,
  Modal,
  Keyboard,
  AppState,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { Spacing, BorderRadius } from '@/constants/theme';
import Toast from 'react-native-toast-message';
import { unifiedStorageService } from '@/services/local-storage';
import { parseLocalDate, ticketDateTimestamp } from '@/utils/dateParser';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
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
      const tagNames = new Map(tags.map(tag => [tag.id, tag.name]));
      const results: Array<Ticket | null> = await Promise.all(candidates.map(async item => {
        const ticket = await unifiedStorageService.getTicket(item.id);
        if (!ticket) return null;
        if (selectedTagId && !ticket.tags.includes(tagNames.get(selectedTagId) || '')) return null;
        if (selectedCollectionId && ticket.collectionId !== selectedCollectionId) return null;
        const collection = ticket.collectionId
          ? { id: ticket.collectionId, name: ticket.collectionName || '' }
          : undefined;

        return {
          id: ticket.id,
          title: ticket.title,
          ocrText: ticket.ocrText || null,
          location: ticket.location || null,
          ticketDate: ticket.ticketDate || null,
          isPrivate: ticket.isPrivate,
          images: ticket.isPrivate ? [] : ticket.images.map(image => ({
            id: image.id,
            url: unifiedStorageService.getTicketImageUri(ticket.id, image.localPath),
            thumbnailUrl: unifiedStorageService.getTicketImageUri(ticket.id, image.thumbnailPath || image.localPath),
          })),
          tags: ticket.tags.map(name => ({ id: tags.find(tag => tag.name === name)?.id || name, name })),
          ...(collection ? { collection } : {}),
        };
      }));
      const visibleResults = results.filter((ticket): ticket is Ticket => ticket !== null);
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
  }, [searchText, selectedTagId, selectedCollectionId, sortBy, t, tags]);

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
    <TouchableOpacity style={styles.resultCard} onPress={() => handleTicketPress(item.id)}>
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
            <View style={styles.resultTag}>
              <ThemedText variant="caption" color={theme.primary}>{item.tags[0].name}</ThemedText>
            </View>
          )}
        </View>
      </View>
      <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} />
    </TouchableOpacity>
  );

  // 初始化加载筛选选项
  React.useEffect(() => {
    loadFilterOptions();
  }, [loadFilterOptions]);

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
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader showBack title={t("搜索票据")} />

      <FlatList
        data={searchResults}
        renderItem={renderResultItem}
        keyExtractor={item => item.id}
        contentContainerStyle={[styles.scrollContent, styles.resultList]}
        showsVerticalScrollIndicator={false}
        ListHeaderComponent={
          <>
            {/* 搜索框 */}
            <View style={styles.searchSection}>
              <View style={styles.searchRow}>
                <View style={styles.searchInputContainer}>
                  <FontAwesome6 name="magnifying-glass" size={14} color={theme.textMuted} />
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
                    <TouchableOpacity onPress={() => setSearchText('')}>
                      <FontAwesome6 name="xmark" size={14} color={theme.textMuted} />
                    </TouchableOpacity>
                  )}
                </View>
                <TouchableOpacity style={styles.searchBtn} onPress={handleSearch}>
                  <ThemedText variant="smallMedium" color={theme.buttonPrimaryText}>{t("搜索")}</ThemedText>
                </TouchableOpacity>
              </View>
            </View>

            {/* 筛选区域 */}
            <View style={styles.filterSection}>
              <View style={styles.filterRow}>
                <TouchableOpacity
                  style={[styles.filterBtn, selectedTagId && styles.filterBtnActive]}
                  onPress={() => setShowTagModal(true)}
                >
                  <FontAwesome6 name="tag" size={12} color={selectedTagId ? theme.buttonPrimaryText : theme.textSecondary} />
                  <ThemedText variant="small" color={selectedTagId ? theme.buttonPrimaryText : theme.textSecondary} style={{ marginLeft: 4 }}>
                    {selectedTagId ? tags.find(t => t.id === selectedTagId)?.name : t("标签")}
                  </ThemedText>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.filterBtn, selectedCollectionId && styles.filterBtnActive]}
                  onPress={() => setShowCollectionModal(true)}
                >
                  <FontAwesome6 name="folder" size={12} color={selectedCollectionId ? theme.buttonPrimaryText : theme.textSecondary} />
                  <ThemedText variant="small" color={selectedCollectionId ? theme.buttonPrimaryText : theme.textSecondary} style={{ marginLeft: 4 }}>
                    {selectedCollectionId ? collections.find(c => c.id === selectedCollectionId)?.name : t("合集")}
                  </ThemedText>
                </TouchableOpacity>

                <TouchableOpacity style={styles.filterBtn} onPress={() => setShowSortModal(true)}>
                  <FontAwesome6 name="arrow-down-short-wide" size={12} color={theme.textSecondary} />
                  <ThemedText variant="small" color={theme.textSecondary} style={{ marginLeft: 4 }}>
                    {sortBy === 'relevance' ? t("相关度") : sortBy === 'newest' ? t("最新") : t("最早")}
                  </ThemedText>
                </TouchableOpacity>

                {(selectedTagId || selectedCollectionId || searchText) && (
                  <TouchableOpacity style={styles.clearBtn} onPress={clearFilters}>
                    <FontAwesome6 name="rotate-left" size={12} color={theme.textMuted} />
                  </TouchableOpacity>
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
            <View style={styles.loadingContainer}>
              <ActivityIndicator size="large" color={theme.primary} />
            </View>
          ) : hasSearched ? (
            <View style={styles.emptyContainer}>
              <FontAwesome6 name="magnifying-glass" size={48} color={theme.textMuted} />
              <ThemedText variant="body" color={theme.textMuted} style={{ marginTop: Spacing.md }}>
                {t("未找到匹配的票据")}</ThemedText>
              <ThemedText variant="small" color={theme.textMuted}>{t("请尝试其他关键词或筛选条件")}</ThemedText>
              {(searchText || selectedTagId || selectedCollectionId) && (
                <TouchableOpacity
                  style={styles.emptyClearBtn}
                  onPress={clearFilters}
                >
                  <ThemedText variant="small" color={theme.primary}>{t("清除筛选")}</ThemedText>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <View style={styles.emptyContainer}>
              <FontAwesome6 name="magnifying-glass" size={48} color={theme.textMuted} />
              <ThemedText variant="body" color={theme.textMuted} style={{ marginTop: Spacing.md }}>
                {t("输入关键词开始搜索")}</ThemedText>
              <ThemedText variant="small" color={theme.textMuted}>{t("可搜索票据标题、OCR识别内容")}</ThemedText>
            </View>
          )
        }
      />

      {/* 标签筛选弹窗 */}
      <Modal visible={showTagModal} transparent animationType="fade" onRequestClose={() => setShowTagModal(false)}>
        <TouchableOpacity style={styles.modalOverlay} onPress={() => setShowTagModal(false)}>
          <View style={styles.pickerModal}>
            <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("选择标签")}</ThemedText>
            <ScrollView showsVerticalScrollIndicator={false}>
              <TouchableOpacity 
                style={[styles.pickerItem, !selectedTagId && styles.pickerItemActive]}
                onPress={() => { setSelectedTagId(null); setShowTagModal(false); }}
              >
                <ThemedText variant="body" color={!selectedTagId ? theme.primary : theme.textPrimary}>{t("全部标签")}</ThemedText>
              </TouchableOpacity>
              {tags.map(tag => (
                <TouchableOpacity 
                  key={tag.id}
                  style={[styles.pickerItem, selectedTagId === tag.id && styles.pickerItemActive]}
                  onPress={() => { setSelectedTagId(tag.id); setShowTagModal(false); }}
                >
                  <ThemedText variant="body" color={selectedTagId === tag.id ? theme.primary : theme.textPrimary}>{tag.name}</ThemedText>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 合集筛选弹窗 */}
      <Modal visible={showCollectionModal} transparent animationType="fade" onRequestClose={() => setShowCollectionModal(false)}>
        <TouchableOpacity style={styles.modalOverlay} onPress={() => setShowCollectionModal(false)}>
          <View style={styles.pickerModal}>
            <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("选择合集")}</ThemedText>
            <ScrollView showsVerticalScrollIndicator={false}>
              <TouchableOpacity 
                style={[styles.pickerItem, !selectedCollectionId && styles.pickerItemActive]}
                onPress={() => { setSelectedCollectionId(null); setShowCollectionModal(false); }}
              >
                <ThemedText variant="body" color={!selectedCollectionId ? theme.primary : theme.textPrimary}>{t("全部合集")}</ThemedText>
              </TouchableOpacity>
              {collections.map(collection => (
                <TouchableOpacity 
                  key={collection.id}
                  style={[styles.pickerItem, selectedCollectionId === collection.id && styles.pickerItemActive]}
                  onPress={() => { setSelectedCollectionId(collection.id); setShowCollectionModal(false); }}
                >
                  <ThemedText variant="body" color={selectedCollectionId === collection.id ? theme.primary : theme.textPrimary}>{collection.name}</ThemedText>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </View>
        </TouchableOpacity>
      </Modal>

      {/* 排序弹窗 */}
      <Modal visible={showSortModal} transparent animationType="fade" onRequestClose={() => setShowSortModal(false)}>
        <TouchableOpacity style={styles.modalOverlay} onPress={() => setShowSortModal(false)}>
          <View style={styles.pickerModal}>
            <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.pickerTitle}>{t("排序方式")}</ThemedText>
            {SORT_OPTIONS.map(item => (
              <TouchableOpacity
                key={item.value}
                style={[styles.pickerItem, sortBy === item.value && styles.pickerItemActive]}
                onPress={() => { setSortBy(item.value); setShowSortModal(false); }}
              >
                <ThemedText variant="body" color={sortBy === item.value ? theme.primary : theme.textPrimary}>{item.label}</ThemedText>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </Screen>
  );
}
