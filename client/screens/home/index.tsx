import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  View,
  TouchableOpacity,
  FlatList,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Keyboard,
  BackHandler,
  AppState,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import AppHeader from '@/components/AppHeader';
import { FilterDropdown } from '@/components/DropdownPicker';
import { Spacing, IconSize, getTagColor } from '@/constants/theme';
import Toast from 'react-native-toast-message';
import { unifiedStorageService } from '@/services/local-storage';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { parseLocalDate } from '@/utils/dateParser';
import { createStyles } from './styles';
import { intersectSelectedIds } from './selection';
import { matchesTicketFilters } from '@/services/local-storage/ticket-filter';
import { PressableScale } from '@/components/Motion';
import { Chip, ConfirmDialog, EmptyState, TicketListSkeleton } from '@/components/ui';
import { formatTicketAmount } from '@/services/ticket-fields/ticketFields';

interface Ticket {
  id: string;
  title: string;
  summary?: string;
  ocrText: string | null;
  collectionId: string | null;
  location: string | null;
  notes: string | null;
  ticketDate: string | null;
  amount?: string;
  currency?: string;
  isPrivate: boolean;
  createdAt: string;
  images: Array<{
    id: string;
    url: string;
    thumbnailUrl?: string;
    localPath?: string;
    sortOrder: number;
  }>;
  tags: Array<{
    id: string;
    name: string;
  }>;
  collection?: {
    id: string;
    name: string;
  };
  // 本地票据特有
  thumbnailPath?: string;
  imageCount?: number;
}

interface Tag {
  id: string;
  name: string;
}

interface Collection {
  id: string;
  name: string;
}

export default function HomeScreen() {
  const { t, formatDate: formatLocalizedDate } = useI18n();
  const { theme, isDark } = useTheme();
  const { runExclusive } = useAppOperation();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();

  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [isLoading, setIsLoading] = useState(true); // 初始为 true，显示加载状态
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(false);

  // 搜索状态
  const [searchText, setSearchText] = useState('');
  const [isSearching, setIsSearching] = useState(false);

  // 筛选状态
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<'newest' | 'oldest'>('newest');

  // 筛选选项数据
  const [tags, setTags] = useState<Tag[]>([]);
  const [collections, setCollections] = useState<Collection[]>([]);

  // 下拉菜单展开状态
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);

  // 批量选择模式
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showActionMenu, setShowActionMenu] = useState(false);
  const [isBatchOperating, setIsBatchOperating] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);

  // 双击返回退出逻辑
  const lastBackPressTime = useRef(0);
  const EXIT_TIMEOUT = 2000; // 2秒内双击退出

  // 加载状态管理
  const latestTicketRequestRef = useRef(0);
  const hasInitializedRef = useRef(false);
  const isFirstFocusRef = useRef(true); // 标记是否是首次获得焦点
  const hasListDataRef = useRef(false); // 列表是否已有可展示的数据，用于区分首屏加载与静默刷新
  const isRefreshingListRef = useRef(false); // 合并同一时刻来自焦点、前台、隐私事件的重复刷新

  // 加载基础数据（标签、合集）
  const loadBaseData = useCallback(async () => {
    try {
      const [tagsData, collectionsData] = await Promise.all([
        unifiedStorageService.getTags(),
        unifiedStorageService.getCollections(),
      ]);

      setTags(tagsData.map(t => ({ id: t.id, name: t.name })));
      setCollections(collectionsData.map(c => ({ id: c.id, name: c.name })));
    } catch (error) {
      console.error('加载基础数据失败:', error);
    }
  }, []);

  // 加载票据列表（使用统一存储服务）
  const fetchTickets = useCallback(async (forceRefresh = false) => {
    const requestId = ++latestTicketRequestRef.current;
    setIsSearching(false);
    // 列表已有数据时静默刷新，避免返回页面或切回前台时整屏闪成加载态。
    const showLoading = !hasListDataRef.current;
    if (showLoading) setIsLoading(true);

    try {
      // 使用统一存储服务获取票据索引
      const ticketItems = await unifiedStorageService.getTickets(
        {
          sortBy,
          tagFilter: selectedTag ?? undefined,
          collectionFilter: selectedCollection ?? undefined,
        }
      );

      // 转换为Ticket格式
      const ticketsData: Ticket[] = ticketItems.map(item => ({
        id: item.id,
        title: item.title,
        ticketDate: item.ticketDate,
        amount: item.isPrivate ? undefined : item.amount,
        currency: item.isPrivate ? undefined : item.currency,
        createdAt: item.createdAt,
        thumbnailPath: item.thumbnailPath,
        imageCount: item.imageCount,
        isPrivate: item.isPrivate || false,
        images: item.thumbnailPath ? [{
          id: '0',
          url: item.thumbnailPath,
          thumbnailUrl: item.thumbnailPath,
          sortOrder: 0,
        }] : [],
        tags: (item.tagRefs ?? []).map(tag => ({ id: tag.id, name: tag.name })),
        ocrText: null,
        collectionId: item.collectionId ?? null,
        collection: item.collectionId && item.collectionName
          ? { id: item.collectionId, name: item.collectionName }
          : undefined,
        location: null,
        notes: null,
      }));

      if (requestId === latestTicketRequestRef.current) {
        setTickets(ticketsData);
        setLoadError(false);
        hasListDataRef.current = true;
      }
    } catch (error) {
      console.error('获取票据列表失败:', error);
      if (requestId === latestTicketRequestRef.current) setLoadError(true);
    } finally {
      if (requestId === latestTicketRequestRef.current && showLoading) {
        setIsLoading(false);
      }
    }
  }, [selectedTag, selectedCollection, sortBy]);

  // 初始化：并行加载本地数据（不等待认证）
  useEffect(() => {
    const initAndLoad = async () => {
      if (hasInitializedRef.current) return;
      hasInitializedRef.current = true;

      try {
        await unifiedStorageService.initialize();
        loadBaseData();
        fetchTickets(true);
      } catch (error) {
        hasInitializedRef.current = false;
        setIsLoading(false);
        setLoadError(true);
        console.error('初始化本地存储失败:', error);
      }
    };

    initAndLoad();
  }, [loadBaseData, fetchTickets]);

  // 搜索票据
  const handleSearch = useCallback(async () => {
    const keyword = searchText.trim();

    if (!keyword) {
      // 如果搜索词为空，重新加载全部票据
      fetchTickets();
      return;
    }

    setIsSearching(true);
    Keyboard.dismiss();
    const requestId = ++latestTicketRequestRef.current;

    try {
      // 使用统一存储服务搜索
      const results = await unifiedStorageService.searchTickets(keyword);
      if (requestId !== latestTicketRequestRef.current) return;

      const ticketsData: Ticket[] = results
        .filter(item => matchesTicketFilters(item, {
          tagId: selectedTag,
          collectionId: selectedCollection,
        }))
        .sort((left, right) => {
          const timeLeft = new Date(left.createdAt).getTime();
          const timeRight = new Date(right.createdAt).getTime();
          return sortBy === 'oldest' ? timeLeft - timeRight : timeRight - timeLeft;
        })
        .map(item => ({
        id: item.id,
        title: item.title,
        ticketDate: item.ticketDate,
        amount: item.isPrivate ? undefined : item.amount,
        currency: item.isPrivate ? undefined : item.currency,
        createdAt: item.createdAt,
        thumbnailPath: item.thumbnailPath,
        imageCount: item.imageCount,
        images: item.thumbnailPath ? [{
          id: '0',
          url: item.thumbnailPath,
          thumbnailUrl: item.thumbnailPath,
          sortOrder: 0,
        }] : [],
        tags: (item.tagRefs ?? []).map(tag => ({ id: tag.id, name: tag.name })),
        ocrText: null,
        collectionId: item.collectionId ?? null,
        collection: item.collectionId && item.collectionName
          ? { id: item.collectionId, name: item.collectionName }
          : undefined,
        location: null,
        notes: null,
          isPrivate: item.isPrivate || false,
        }));

       setTickets(ticketsData);

      if (ticketsData.length === 0) {
        Toast.show({ type: 'info', text1: t("未找到相关票据"), position: 'top' });
      }
    } catch (error) {
      if (requestId !== latestTicketRequestRef.current) return;
      console.error('搜索失败:', error);
      Toast.show({ type: 'error', text1: t("搜索失败"), text2: t("请稍后重试") });
    } finally {
      if (requestId === latestTicketRequestRef.current) setIsSearching(false);
    }
  }, [fetchTickets, searchText, selectedTag, selectedCollection, sortBy, t]);

  // 筛选/排序变化时，若正在搜索则沿用关键词重新查询，避免结果与当前筛选不一致。
  useEffect(() => {
    if (!hasInitializedRef.current) return;
    if (searchText.trim()) void handleSearch();
    else fetchTickets(true);
    // 仅在筛选/排序变化时触发；输入关键词由搜索按钮提交。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTag, selectedCollection, sortBy]);

  // 清除搜索
  const clearSearch = () => {
    setSearchText('');
    fetchTickets();
  };

  // 统一的“重新拉取当前视图”入口：搜索态下保持关键字生效，并合并
  // 焦点、回前台、隐私解锁等多个来源在同一时刻触发的重复刷新。
  // 依赖全部通过 ref 读取，保证 refreshList 自身恒定，避免 useFocusEffect 因回调变化重复触发。
  const searchTextRef = useRef(searchText);
  const listActionsRef = useRef({ fetchTickets, loadBaseData, handleSearch });
  useEffect(() => {
    searchTextRef.current = searchText;
  }, [searchText]);
  useEffect(() => {
    listActionsRef.current = { fetchTickets, loadBaseData, handleSearch };
  });

  const refreshList = useCallback(async () => {
    if (isRefreshingListRef.current) return;
    isRefreshingListRef.current = true;
    try {
      const actions = listActionsRef.current;
      if (searchTextRef.current.trim()) {
        await actions.handleSearch();
      } else {
        await Promise.all([actions.loadBaseData(), actions.fetchTickets(true)]);
      }
    } finally {
      isRefreshingListRef.current = false;
    }
  }, []);

  // 页面返回焦点时刷新数据（用于从其他页面返回的场景）
  useFocusEffect(
    useCallback(() => {
      // 跳过首次获得焦点（初始化时已经加载过数据了）
      if (isFirstFocusRef.current) {
        isFirstFocusRef.current = false;
        return;
      }

      // 从其他页面返回，刷新数据
      void refreshList();
    }, [refreshList])
  );

  // 隐私会话 TTL 到期时清除已解锁数据，并让进行中的请求失效。
  useEffect(() => {
    const unsubscribe = subscribePrivacySession(unlocked => {
      latestTicketRequestRef.current += 1;
      setIsSearching(false);
      if (!unlocked) {
        setTickets([]);
        hasListDataRef.current = false;
        setSelectMode(false);
        setSelectedIds(new Set());
        setShowActionMenu(false);
        setIsLoading(false);
      } else {
        void refreshList();
      }
    });
    return unsubscribe;
  }, [refreshList]);

  // 隐私会话切后台即锁定：立刻清空列表并在回到前台时重新拉取，
  // 避免已解锁私密票据的标题残留在屏幕上
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') {
        void refreshList();
      } else {
        setTickets([]);
        hasListDataRef.current = false;
        setSelectMode(false);
        setSelectedIds(new Set());
      }
    });
    return () => subscription.remove();
  }, [refreshList]);

  const visibleSelectedIds = useMemo(
    () => intersectSelectedIds(selectedIds, tickets),
    [selectedIds, tickets],
  );
  useEffect(() => {
    setSelectedIds(current => {
      const visible = intersectSelectedIds(current, tickets);
      return visible.size === current.size ? current : visible;
    });
  }, [tickets]);

  // 下拉刷新
  const handleRefresh = useCallback(async () => {
    setIsRefreshing(true);
    try {
      // 沿用当前视图（搜索态继续按关键字刷新）
      await refreshList();
    } catch (error) {
      console.error('刷新失败:', error);
      Toast.show({ type: 'error', text1: t("刷新失败"), position: 'top' });
    } finally {
      setIsRefreshing(false);
    }
  }, [refreshList, t]);

  // 跳转到新建票据页面
  const handleNewTicket = () => {
    router.push('/ticket-upload');
  };

  // 跳转到票据详情
  const handleTicketPress = (ticketId: string) => {
    router.push('/ticket-detail', { id: ticketId });
  };

  // 格式化日期
  const formatDate = (dateStr: string) => {
    const date = parseLocalDate(dateStr);
    if (!date) return '';
    return formatLocalizedDate(date, { month: 'numeric', day: 'numeric' });
  };

  // 清除所有筛选
  const clearFilters = () => {
    // 有筛选条件时，状态变化会由下方 useEffect 统一触发重新加载，此处再取一次会造成重复请求。
    const hasActiveFilter = selectedTag !== null || selectedCollection !== null || sortBy !== 'newest';
    setSelectedTag(null);
    setSelectedCollection(null);
    setSortBy('newest');
    setSearchText('');
    if (!hasActiveFilter) {
      fetchTickets();
    }
  };

  // 处理下拉菜单切换
  const handleDropdownToggle = (dropdown: string) => {
    setOpenDropdown(openDropdown === dropdown ? null : dropdown);
  };

  // 处理筛选变更
  const handleFilterChange = (type: string, value: string | null) => {
    if (type === 'tag') setSelectedTag(value);
    else if (type === 'collection') setSelectedCollection(value);
    // 排序没有“全部”状态，收到空值时回到默认排序，避免非法 sortBy 传入存储层。
    else if (type === 'sort') setSortBy(value === 'oldest' ? 'oldest' : 'newest');
    setOpenDropdown(null);
  };

  // 进入选择模式
  const enterSelectMode = (ticketId: string) => {
    setSelectMode(true);
    setSelectedIds(new Set([ticketId]));
  };

  // 退出选择模式
  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setShowActionMenu(false);
  }, []);

  // 处理返回键 - 使用 useFocusEffect 确保只在首页聚焦时生效
  useFocusEffect(
    useCallback(() => {
      const backHandler = BackHandler.addEventListener('hardwareBackPress', () => {
        // 如果在选择模式，先退出选择模式
        if (selectMode) {
          exitSelectMode();
          return true;
        }

        // 双击返回退出应用
        const now = Date.now();
        if (now - lastBackPressTime.current < EXIT_TIMEOUT) {
          // 退出应用
          BackHandler.exitApp();
          return true;
        }

        // 第一次按返回键，显示提示
        lastBackPressTime.current = now;
        Toast.show({
          type: 'info',
          text1: t("再按一次退出应用"),
          position: 'bottom',
          visibilityTime: 2000,
        });
        return true;
      });

      return () => backHandler.remove();
    }, [exitSelectMode, selectMode, t])
  );

  // 切换选择状态
  const toggleSelection = (ticketId: string) => {
    const newSet = new Set(visibleSelectedIds);
    if (newSet.has(ticketId)) {
      newSet.delete(ticketId);
    } else {
      newSet.add(ticketId);
    }
    setSelectedIds(newSet);
  };

  // 全选/取消全选
  const toggleSelectAll = () => {
    if (visibleSelectedIds.size === tickets.length) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(tickets.map(t => t.id)));
    }
  };

  // 批量删除
  const handleBatchDelete = () => {
    if (visibleSelectedIds.size === 0) return;
    setShowDeleteConfirm(true);
  };

  const confirmBatchDelete = async () => {
    const ids = [...visibleSelectedIds];
    setShowDeleteConfirm(false);
    setIsBatchOperating(true);
    try {
      const result = await runExclusive(
        t("批量删除票据"),
        mutation => mutation.deleteTickets(ids),
      );
      if (result.failed.length === 0) {
        Toast.show({
          type: 'success',
          text1: t("删除成功"),
          text2: t("{count} 张票据已移入回收站", { count: result.succeeded.length }),
          position: 'top',
        });
        exitSelectMode();
      } else {
        setSelectedIds(new Set(result.failed.map(item => item.id)));
        Toast.show({
          type: 'error',
          text1: t("部分票据删除失败"),
          text2: t("已删除 {succeeded} 张，失败 {failed} 张：{reason}", { succeeded: result.succeeded.length, failed: result.failed.length, reason: result.failed[0].reason }),
          position: 'top',
        });
      }
      await fetchTickets();
    } catch (error) {
      Toast.show({
        type: 'error',
        text1: t("删除失败"),
        text2: error instanceof Error ? t(error.message) : t("请稍后重试"),
      });
    } finally {
      setIsBatchOperating(false);
    }
  };

  // 批量备份
  const handleBatchBackup = () => {
    if (visibleSelectedIds.size === 0) return;
    const ids = [...visibleSelectedIds];
    exitSelectMode();
    router.push('/backup', { ticketIds: ids });
  };

  const handleBatchShare = () => {
    if (visibleSelectedIds.size === 0) return;
    const ids = [...visibleSelectedIds];
    exitSelectMode();
    router.push('/pdf-export', { ticketIds: ids });
  };

  const renderTicketItem = ({ item, index }: { item: Ticket; index: number }) => {
    const isSelected = visibleSelectedIds.has(item.id);

    // 获取图片URI（本地票据需要拼接完整路径）
    const getThumbnailUri = () => {
      if (item.thumbnailPath) {
        // 检查是否是本地路径
        if (!item.thumbnailPath.startsWith('http')) {
          return unifiedStorageService.getTicketImageUri(item.id, item.thumbnailPath);
        }
        return item.thumbnailPath;
      }
      if (item.images[0]?.thumbnailUrl) {
        if (!item.images[0].thumbnailUrl.startsWith('http')) {
          return unifiedStorageService.getTicketImageUri(item.id, item.images[0].thumbnailUrl);
        }
        return item.images[0].thumbnailUrl;
      }
      return null;
    };

    const isPrivateTicket = item.isPrivate;
    // 私密票据的缩略图为加密文件，直接显示锁图标占位，避免加载 .enc 二进制导致空白图
    const thumbnailUri = isPrivateTicket ? null : getThumbnailUri();
    const imageCount = item.imageCount || item.images.length;

    return (
    <PressableScale
      style={[styles.ticketCard, isSelected && styles.ticketCardSelected]}
      pressedScale={0.99}
      onPress={() => selectMode ? toggleSelection(item.id) : handleTicketPress(item.id)}
      onLongPress={() => !selectMode && enterSelectMode(item.id)}
      delayLongPress={500}
      accessibilityLabel={isPrivateTicket ? t("{name}，私密票据", { name: item.title }) : item.title}
      accessibilityState={{ selected: isSelected }}
    >
      {/* 选择模式下显示复选框 */}
      {selectMode && (
        <View style={styles.checkboxContainer}>
          <View style={[
            styles.checkbox,
            isSelected && { backgroundColor: theme.accent, borderColor: theme.accent }
          ]}>
            {isSelected && (
              <FontAwesome6 name="check" size={IconSize.xs} color={theme.onAccent} />
            )}
          </View>
        </View>
      )}

      {/* 缩略图 */}
      <View style={styles.thumbnailContainer}>
        {thumbnailUri ? (
          <Image
            source={{ uri: thumbnailUri }}
            style={styles.thumbnail}
            contentFit="cover"
            cachePolicy="memory-disk"
          />
        ) : (
          <View style={[styles.thumbnail, styles.thumbnailPlaceholder]}>
            <FontAwesome6 name={isPrivateTicket ? 'lock' : 'image'} size={20} color={theme.textMuted} />
          </View>
        )}
        {imageCount > 1 && (
          <View style={styles.imageCount}>
            <FontAwesome6 name="images" size={10} color="#FFFFFF" />
            <ThemedText variant="caption" color="#FFFFFF" style={{ marginLeft: 2 }}>
              {imageCount}
            </ThemedText>
          </View>
        )}
        {/* 私密票据锁标识已移除，保留右侧标题旁的锁图标 */}
      </View>

      {/* 内容 */}
      <View style={styles.ticketContent}>
        <View style={styles.titleRow}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} numberOfLines={1} style={{ flex: 1 }}>
            {item.title}
          </ThemedText>
          {/* 私密票据标题旁的锁图标 */}
          {item.isPrivate && (
            <FontAwesome6 name="lock" size={IconSize.xs} color={theme.textMuted} />
          )}
        </View>

        {/* 标签 */}
        {item.tags.length > 0 && (
          <View style={styles.tagRow}>
            {item.tags.slice(0, 2).map(tag => (
              <Chip key={tag.id} label={tag.name} color={getTagColor(tag.name)} />
            ))}
            {item.tags.length > 2 && (
              <ThemedText variant="caption" color={theme.textMuted}>
                +{item.tags.length - 2}
              </ThemedText>
            )}
          </View>
        )}

        {/* 底部信息 */}
        <View style={styles.ticketMeta}>
          {!item.isPrivate && item.amount ? (
            <View style={styles.metaItem}>
              <FontAwesome6 name="coins" size={IconSize.xs} color={theme.textMuted} />
              <ThemedText variant="captionMedium" color={theme.textSecondary}>
                {formatTicketAmount(item.amount, item.currency)}
              </ThemedText>
            </View>
          ) : null}
          {item.ticketDate && (
            <View style={styles.metaItem}>
              <FontAwesome6 name="calendar" size={IconSize.xs} color={theme.textMuted} />
              <ThemedText variant="caption" color={theme.textMuted}>
                {formatDate(item.ticketDate)}
              </ThemedText>
            </View>
          )}
        </View>
      </View>

      {/* 箭头（非选择模式） */}
      {!selectMode && <FontAwesome6 name="chevron-right" size={IconSize.xs} color={theme.textMuted} />}
    </PressableScale>
  );
  };

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top']}
      style={{ paddingBottom: selectMode ? 0 : insets.bottom }}
    >
      <AppHeader />

      <FlatList
        data={tickets}
        renderItem={renderTicketItem}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.scrollContent, styles.ticketList]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl
            refreshing={isRefreshing}
            onRefresh={handleRefresh}
            colors={[theme.accent]}
            tintColor={theme.accent}
            title={t("下拉刷新")}
            titleColor={theme.textMuted}
          />
        }
        ListHeaderComponent={
          <>
            {/* 搜索框 - 可直接输入搜索 */}
            <View style={styles.searchBar}>
              <FontAwesome6 name="magnifying-glass" size={IconSize.sm} color={theme.textMuted} />
              <TextInput
                style={styles.searchInput}
                placeholder={t("搜索票据...")}
                placeholderTextColor={theme.textMuted}
                value={searchText}
                onChangeText={setSearchText}
                onSubmitEditing={handleSearch}
                returnKeyType="search"
              />
              {searchText.length > 0 && (
                <TouchableOpacity onPress={clearSearch} style={styles.clearSearchBtn} accessibilityRole="button" accessibilityLabel={t("清除搜索")}>
                  <FontAwesome6 name="xmark" size={IconSize.sm} color={theme.textMuted} />
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.searchBtn} onPress={handleSearch} accessibilityRole="button" accessibilityLabel={t("搜索")}>
                {isSearching ? (
                  <ActivityIndicator size="small" color={theme.onAccent} />
                ) : (
                  <ThemedText variant="smallMedium" color={theme.onAccent}>{t("搜索")}</ThemedText>
                )}
              </TouchableOpacity>
            </View>

            {/* 新建票据按钮 */}
            <PressableScale style={styles.newTicketBtn} onPress={handleNewTicket} pressedScale={0.985} accessibilityRole="button" accessibilityLabel={t("新建票据")}>
              <View style={styles.newTicketIcon}>
                <FontAwesome6 name="plus" size={IconSize.md} color={theme.onAccent} />
              </View>
              <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("新建票据")}</ThemedText>
            </PressableScale>

            {/* 筛选区域 */}
            <View style={styles.filterSection}>
              <View style={styles.filterRow}>
                {/* 标签筛选 */}
                <FilterDropdown
                  value={selectedTag}
                  options={tags.map(t => ({ id: t.id, name: t.name }))}
                  placeholder={t("标签")}
                  onChange={(v) => handleFilterChange('tag', v)}
                  theme={theme}
                />

                {/* 合集筛选 */}
                <FilterDropdown
                  value={selectedCollection}
                  options={collections.map(c => ({ id: c.id, name: c.name }))}
                  placeholder={t("合集")}
                  onChange={(v) => handleFilterChange('collection', v)}
                  theme={theme}
                />

                {/* 排序 */}
                <FilterDropdown
                  value={sortBy === 'newest' ? 'newest' : 'oldest'}
                  options={[
                    { id: 'newest', name: t("最新") },
                    { id: 'oldest', name: t("最早") },
                  ]}
                  placeholder={t("排序")}
                  showAllOption={false}
                  onChange={(v) => handleFilterChange('sort', v)}
                  theme={theme}
                />

                {/* 清除筛选 */}
                {(selectedTag || selectedCollection || searchText) && (
                  <TouchableOpacity style={styles.clearBtn} onPress={clearFilters}>
                    <FontAwesome6 name="xmark" size={12} color={theme.textMuted} />
                  </TouchableOpacity>
                )}
              </View>
            </View>

            {/* 票据列表标题 */}
            <View style={styles.ticketSection}>
              <View style={styles.sectionHeader}>
                <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                  {searchText ? t("搜索结果") : t("我的票据")}
                </ThemedText>
                <ThemedText variant="small" color={theme.textMuted}>
                  {t("共 {count} 张", { count: tickets.length })}</ThemedText>
              </View>
            </View>
          </>
        }
        ListEmptyComponent={
          isLoading ? (
            <TicketListSkeleton count={5} />
          ) : loadError ? (
            <EmptyState
              icon="triangle-exclamation"
              title={t("加载失败")}
              description={t("请稍后重试")}
              actionLabel={t("重试")}
              onAction={() => { void refreshList(); }}
            />
          ) : (
            <EmptyState
              icon={searchText ? 'magnifying-glass' : 'ticket'}
              title={searchText ? t("未找到相关票据") : t("暂无票据")}
              description={searchText ? t("尝试其他关键词") : t("点击上方按钮开始添加")}
              actionLabel={searchText ? t("清除筛选") : t("新建票据")}
              onAction={searchText ? clearFilters : handleNewTicket}
            />
          )
        }
      />

      {/* 选择模式顶部栏 */}
      {selectMode && (
        <View style={styles.selectModeBar}>
          <TouchableOpacity onPress={exitSelectMode} style={styles.selectModeCancel} accessibilityRole="button" accessibilityLabel={t("取消")}>
            <FontAwesome6 name="xmark" size={IconSize.lg} color={theme.onAccent} />
          </TouchableOpacity>
          <ThemedText variant="bodyMedium" color={theme.onAccent}>
            {t("已选择 {count} 项", { count: visibleSelectedIds.size })}</ThemedText>
          <TouchableOpacity onPress={toggleSelectAll} accessibilityRole="button">
            <ThemedText variant="smallMedium" color={theme.onAccent}>
              {visibleSelectedIds.size === tickets.length ? t("取消全选") : t("全选")}
            </ThemedText>
          </TouchableOpacity>
        </View>
      )}

      {/* 选择模式底部操作菜单 */}
      {selectMode && (
        <View style={[styles.bottomActionBar, { paddingBottom: insets.bottom + Spacing.md }]}>
          <TouchableOpacity
            style={styles.actionItem}
            onPress={handleBatchBackup}
            disabled={visibleSelectedIds.size === 0 || isBatchOperating}
          >
            <View style={[styles.actionIconBg, { backgroundColor: theme.accentSoft }]}>
              {isBatchOperating ? (
                <ActivityIndicator size="small" color={theme.accent} />
              ) : (
                <FontAwesome6 name="file-export" size={IconSize.lg} color={theme.accent} />
              )}
            </View>
            <ThemedText variant="small" color={visibleSelectedIds.size === 0 ? theme.textMuted : theme.textPrimary}>
              {t("备份")}</ThemedText>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionItem}
            onPress={handleBatchDelete}
            disabled={visibleSelectedIds.size === 0 || isBatchOperating}
          >
            <View style={[styles.actionIconBg, { backgroundColor: theme.errorSoft }]}>
              <FontAwesome6 name="trash" size={IconSize.lg} color={theme.error} />
            </View>
            <ThemedText variant="small" color={visibleSelectedIds.size === 0 ? theme.textMuted : theme.textPrimary}>
              {t("删除")}</ThemedText>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionItem}
            onPress={() => Toast.show({ type: 'info', text1: t("敬请期待"), text2: t("此功能正在开发中") })}
            disabled={visibleSelectedIds.size === 0 || isBatchOperating}
          >
            <View style={[styles.actionIconBg, { backgroundColor: theme.accentSoft }]}>
              <FontAwesome6 name="folder" size={IconSize.lg} color={theme.accent} />
            </View>
            <ThemedText variant="small" color={visibleSelectedIds.size === 0 ? theme.textMuted : theme.textPrimary}>
              {t("移动")}</ThemedText>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.actionItem}
            onPress={handleBatchShare}
            disabled={visibleSelectedIds.size === 0 || isBatchOperating}
          >
            <View style={[styles.actionIconBg, { backgroundColor: theme.backgroundTertiary }]}>
              <FontAwesome6 name="share" size={IconSize.lg} color={theme.textSecondary} />
            </View>
            <ThemedText variant="small" color={visibleSelectedIds.size === 0 ? theme.textMuted : theme.textPrimary}>
              {t("分享")}</ThemedText>
          </TouchableOpacity>
        </View>
      )}

      <ConfirmDialog
        visible={showDeleteConfirm}
        title={t("确认删除")}
        message={t("确定要删除选中的 {count} 张票据吗？ 删除后可在回收站中恢复。", { count: visibleSelectedIds.size })}
        confirmLabel={t("删除")}
        cancelLabel={t("取消")}
        destructive
        onConfirm={() => { void confirmBatchDelete(); }}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </Screen>
  );
}
