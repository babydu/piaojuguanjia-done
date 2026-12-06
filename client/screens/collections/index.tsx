import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { ScrollView, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import AppHeader from '@/components/AppHeader';
import { unifiedStorageService } from '@/services/local-storage/UnifiedStorageService';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
import { MotionModal, PressableScale } from '@/components/Motion';
import { Button, Card, ConfirmDialog, EmptyState, Skeleton, TextField } from '@/components/ui';
import { BorderRadius, IconSize, Spacing } from '@/constants/theme';
import { createStyles } from './styles';

interface Collection {
  id: string;
  name: string;
  ticketCount: number;
  createdAt: string;
}

export default function CollectionsScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [collections, setCollections] = useState<Collection[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingCollection, setEditingCollection] = useState<Collection | null>(null);
  const [collectionName, setCollectionName] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Collection | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const hasLoadedRef = useRef(false);

  const fetchCollections = useCallback(async () => {
    // 只在首次加载时展示整屏加载态；后续刷新保留列表，避免隐私解锁或返回页面时闪屏。
    const showFullLoading = !hasLoadedRef.current;
    if (showFullLoading) setIsLoading(true);
    try {
      // 使用统一存储服务获取合集列表
      const collectionsData = await unifiedStorageService.getCollections();
      setCollections(collectionsData.map(c => ({
        id: c.id,
        name: c.name,
        ticketCount: c.ticketCount ?? 0,
        createdAt: c.createdAt,
      })));
      hasLoadedRef.current = true;
    } catch (error) {
      console.error('获取合集列表失败:', error);
    } finally {
      if (showFullLoading) setIsLoading(false);
    }
  }, []);

  useEffect(() => subscribePrivacySession(() => {
    void fetchCollections();
  }), [fetchCollections]);

  useFocusEffect(
    useCallback(() => {
      fetchCollections();
    }, [fetchCollections])
  );

  const handleAddCollection = () => {
    setEditingCollection(null);
    setCollectionName('');
    setModalVisible(true);
  };

  const handleEditCollection = (collection: Collection) => {
    setEditingCollection(collection);
    setCollectionName(collection.name);
    setModalVisible(true);
  };

  const confirmDeleteCollection = async () => {
    const collection = pendingDelete;
    if (!collection) return;
    setPendingDelete(null);
    try {
      // 使用统一存储服务删除合集
      await unifiedStorageService.deleteCollection(collection.id);
      fetchCollections();
    } catch (error) {
      console.error('删除合集失败:', error);
      Toast.show({ type: 'error', text1: t("删除失败，请重试") });
    }
  };

  const handleSaveCollection = async () => {
    if (isSaving) return;
    // 弹窗内的校验反馈统一用 Toast，避免被自绘弹层遮挡。
    if (!collectionName.trim()) {
      Toast.show({ type: 'error', text1: t("合集名称不能为空") });
      return;
    }

    setIsSaving(true);
    try {
      if (editingCollection) {
        // 编辑模式下更新合集
        await unifiedStorageService.updateCollection(editingCollection.id, collectionName.trim());
      } else {
        // 创建模式下创建新合集
        await unifiedStorageService.createCollection(collectionName.trim());
      }
      setModalVisible(false);
      Toast.show({ type: 'success', text1: editingCollection ? t("修改成功") : t("创建成功") });
      fetchCollections();
    } catch (error) {
      console.error('保存合集失败:', error);
      Toast.show({ type: 'error', text1: t("错误"), text2: t("保存失败，请重试") });
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
    >
      <AppHeader
        showBack
        title={t("合集管理")}
        rightAction={<Button label={t("新建")} size="sm" onPress={handleAddCollection} />}
      />

      {/* List */}
      <ScrollView contentContainerStyle={styles.listContent}>
        {isLoading ? (
          [0, 1, 2, 3].map(index => (
            <Card key={index} padding={Spacing.lg} style={styles.collectionItem}>
              <Skeleton width={40} height={40} radius={BorderRadius.md} />
              <View style={styles.collectionInfo}>
                <Skeleton width="52%" height={14} />
                <Skeleton width="28%" height={10} />
              </View>
            </Card>
          ))
        ) : collections.length > 0 ? (
          collections.map(collection => (
            <Card key={collection.id} padding={Spacing.lg} style={styles.collectionItem}>
              <View style={[styles.collectionIcon, { backgroundColor: theme.accentSoft }]}>
                <FontAwesome6 name="folder" size={IconSize.md} color={theme.accent} />
              </View>
              <View style={styles.collectionInfo}>
                <ThemedText variant="bodyMedium" color={theme.textPrimary} numberOfLines={1}>
                  {collection.name}
                </ThemedText>
                <ThemedText variant="caption" color={theme.textMuted}>
                  {t("{count} 张票据", { count: collection.ticketCount })}
                </ThemedText>
              </View>
              <View style={styles.collectionActions}>
                <PressableScale
                  style={styles.actionButton}
                  onPress={() => handleEditCollection(collection)}
                  accessibilityLabel={t("编辑合集")}
                  hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                >
                  <FontAwesome6 name="pen" size={IconSize.sm} color={theme.accent} />
                </PressableScale>
                <PressableScale
                  style={styles.actionButton}
                  onPress={() => setPendingDelete(collection)}
                  accessibilityLabel={t("删除合集")}
                  hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                >
                  <FontAwesome6 name="trash" size={IconSize.sm} color={theme.error} />
                </PressableScale>
              </View>
            </Card>
          ))
        ) : (
          <EmptyState
            icon="folder"
            title={t("暂无合集")}
            actionLabel={t("新建")}
            onAction={handleAddCollection}
          />
        )}
      </ScrollView>

      {/* Modal */}
      <MotionModal
        visible={modalVisible}
        onRequestClose={() => {
          if (!isSaving) setModalVisible(false);
        }}
        panelStyle={[styles.modalPanel, { backgroundColor: theme.surfaceRaised }]}
      >
        <ThemedText variant="h4" color={theme.textPrimary}>
          {editingCollection ? t("编辑合集") : t("新建合集")}
        </ThemedText>
        <TextField
          value={collectionName}
          onChangeText={setCollectionName}
          placeholder={t("请输入合集名称")}
          autoFocus
          onSubmitEditing={() => { void handleSaveCollection(); }}
        />
        <View style={styles.modalActions}>
          <Button
            label={t("取消")}
            variant="secondary"
            onPress={() => setModalVisible(false)}
            style={styles.modalAction}
            disabled={isSaving}
          />
          <Button
            label={t("确定")}
            onPress={() => { void handleSaveCollection(); }}
            style={styles.modalAction}
            loading={isSaving}
          />
        </View>
      </MotionModal>

      {/* Delete Confirm */}
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={t("删除确认")}
        message={pendingDelete ? t("确定要删除合集\"{name}\"吗？", { name: pendingDelete.name }) : undefined}
        confirmLabel={t("删除")}
        cancelLabel={t("取消")}
        destructive
        onConfirm={() => { void confirmDeleteCollection(); }}
        onCancel={() => setPendingDelete(null)}
      />
    </Screen>
  );
}
