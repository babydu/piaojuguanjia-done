import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  ScrollView,
  View,
  FlatList,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import AppHeader from '@/components/AppHeader';
import { unifiedStorageService } from '@/services/local-storage';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
import { MotionModal, PressableScale } from '@/components/Motion';
import { Button, ConfirmDialog, EmptyState, Skeleton, TextField } from '@/components/ui';
import { BorderRadius, IconSize, Spacing, getTagColor } from '@/constants/theme';
import { createStyles } from './styles';

interface Tag {
  id: string;
  name: string;
  ticketCount: number;
}

export default function TagsScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [mergeModalVisible, setMergeModalVisible] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagName, setTagName] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Tag | null>(null);
  const [, setPrivacyRevision] = useState(0);
  const hasLoadedRef = useRef(false);

  // 合并相关状态
  const [isSelectingMerge, setIsSelectingMerge] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [isMerging, setIsMerging] = useState(false);
  const [isSavingTag, setIsSavingTag] = useState(false);

  const fetchTags = useCallback(async () => {
    // 只有首次进入才显示骨架；后续刷新保留列表，避免隐私解锁或返回时闪屏。
    const showFullLoading = !hasLoadedRef.current;
    if (showFullLoading) setIsLoading(true);
    try {
      const localTags = await unifiedStorageService.getTags();
      setTags(localTags.map(tag => ({ id: tag.id, name: tag.name, ticketCount: tag.count })));
      hasLoadedRef.current = true;
    } catch (error) {
      console.error('获取标签列表失败:', error);
    } finally {
      if (showFullLoading) setIsLoading(false);
    }
  }, []);

  useEffect(() => subscribePrivacySession(() => {
    setPrivacyRevision(revision => revision + 1);
    fetchTags();
  }), [fetchTags]);

  useFocusEffect(
    useCallback(() => {
      fetchTags();
    }, [fetchTags])
  );

  const handleAddTag = () => {
    setEditingTag(null);
    setTagName('');
    setModalVisible(true);
  };

  const handleEditTag = (tag: Tag) => {
    setEditingTag(tag);
    setTagName(tag.name);
    setModalVisible(true);
  };

  const handleDeleteTag = (tag: Tag) => {
    setPendingDelete(tag);
  };

  const confirmDeleteTag = async () => {
    const tag = pendingDelete;
    if (!tag) return;
    setPendingDelete(null);
    await deleteTag(tag);
  };

  const deleteTag = async (tag: Tag) => {
    try {
      if (await unifiedStorageService.deleteTag(tag.id)) {
        Toast.show({
          type: 'success',
          text1: t("删除成功"),
          text2: t("标签\"{name}\"已删除", { name: tag.name }),
        });
        fetchTags();
      } else {
        Toast.show({
          type: 'error',
          text1: t("删除失败"),
          text2: t("请重试"),
        });
      }
    } catch (error) {
      console.error('删除标签失败:', error);
      Toast.show({
        type: 'error',
        text1: t("删除失败"),
        text2: t("请重试"),
      });
    }
  };

  const handleSaveTag = async () => {
    if (isSavingTag) return;
    if (!tagName.trim()) {
      Toast.show({
        type: 'error',
        text1: t("标签名称不能为空"),
      });
      return;
    }

    setIsSavingTag(true);
    try {
      const saved = editingTag
        ? await unifiedStorageService.renameTag(editingTag.id, tagName.trim())
        : Boolean(await unifiedStorageService.createTag(tagName.trim()));
      if (saved) {
        setModalVisible(false);
        Toast.show({
          type: 'success',
          text1: editingTag ? t("修改成功") : t("创建成功"),
        });
        fetchTags();
      } else {
        Toast.show({
          type: 'error',
          text1: t("保存失败"),
        });
      }
    } catch (error) {
      console.error('保存标签失败:', error);
      Toast.show({
        type: 'error',
        text1: t("保存失败"),
        text2: t("请重试"),
      });
    } finally {
      setIsSavingTag(false);
    }
  };

  // 合并相关函数
  const toggleTagSelection = (tagId: string) => {
    setSelectedTags(prev =>
      prev.includes(tagId)
        ? prev.filter(id => id !== tagId)
        : [...prev, tagId]
    );
  };

  const startMergeMode = () => {
    setIsSelectingMerge(true);
    setSelectedTags([]);
  };

  const cancelMergeMode = () => {
    setIsSelectingMerge(false);
    setSelectedTags([]);
  };

  const openMergeModal = () => {
    if (selectedTags.length < 2) {
      Toast.show({
        type: 'error',
        text1: t("请至少选择2个标签"),
      });
      return;
    }
    setMergeModalVisible(true);
  };

  const handleMerge = async (targetTagId: string) => {
    const sourceTagIds = selectedTags.filter(id => id !== targetTagId);
    setIsMerging(true);

    try {
      if (!await unifiedStorageService.mergeTags(sourceTagIds, targetTagId)) throw new Error(t("合并失败"));

      Toast.show({
        type: 'success',
        text1: t("合并成功"),
        text2: t("已合并 {count} 个标签", { count: sourceTagIds.length }),
      });
      setMergeModalVisible(false);
      setIsSelectingMerge(false);
      setSelectedTags([]);
      fetchTags();
    } catch (error) {
      console.error('合并标签失败:', error);
      Toast.show({
        type: 'error',
        text1: t("合并失败"),
        text2: t("请重试"),
      });
    } finally {
      setIsMerging(false);
    }
  };

  const renderTagItem = ({ item }: { item: Tag }) => {
    const isSelected = selectedTags.includes(item.id);

    return (
      <PressableScale
        style={[styles.tagItem, isSelected && styles.tagItemSelected]}
        onPress={() => {
          if (isSelectingMerge) {
            toggleTagSelection(item.id);
          }
        }}
        onLongPress={() => {
          if (!isSelectingMerge) {
            handleDeleteTag(item);
          }
        }}
        delayLongPress={500}
        pressedScale={0.99}
        accessibilityRole={isSelectingMerge ? 'checkbox' : 'button'}
        accessibilityState={isSelectingMerge ? { selected: isSelected } : undefined}
        accessibilityLabel={t("{name}，{count} 张票据", { name: item.name, count: item.ticketCount })}
      >
        <View style={styles.tagInfo}>
          {isSelectingMerge && (
            <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
              {isSelected && (
                <FontAwesome6 name="check" size={IconSize.xs} color={theme.onAccent} />
              )}
            </View>
          )}
          <View style={[styles.tagDot, { backgroundColor: getTagColor(item.name) }]} />
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.tagName} numberOfLines={1}>
            {item.name}
          </ThemedText>
          <ThemedText variant="caption" color={theme.textMuted} style={styles.tagCount}>
            {t("{count} 张票据", { count: item.ticketCount })}
          </ThemedText>
        </View>
        {!isSelectingMerge && (
          <View style={styles.tagActions}>
            <PressableScale
              style={styles.actionButton}
              onPress={() => handleEditTag(item)}
              accessibilityLabel={t("编辑标签")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            >
              <FontAwesome6 name="pen" size={IconSize.sm} color={theme.accent} />
            </PressableScale>
            <PressableScale
              style={styles.actionButton}
              onPress={() => handleDeleteTag(item)}
              accessibilityLabel={t("删除标签")}
              hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
            >
              <FontAwesome6 name="trash" size={IconSize.sm} color={theme.error} />
            </PressableScale>
          </View>
        )}
      </PressableScale>
    );
  };

  const selectedTagsData = tags.filter(tag => selectedTags.includes(tag.id));

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
    >
      <AppHeader
        showBack
        title={isSelectingMerge ? t("选择要合并的标签") : t("标签管理")}
        onBackPress={() => {
          if (!isSelectingMerge) return false;
          cancelMergeMode();
          return true;
        }}
        rightAction={
          isSelectingMerge ? (
            <Button
              label={t("合并({count})", { count: selectedTags.length })}
              size="sm"
              onPress={openMergeModal}
              disabled={selectedTags.length < 2}
            />
          ) : (
            <Button label={t("新建")} size="sm" onPress={handleAddTag} />
          )
        }
      />

      {/* Merge Mode Hint */}
      {isSelectingMerge && (
        <View style={styles.mergeHint}>
          <ThemedText variant="small" color={theme.textSecondary}>
            {t("点击选择要合并的标签，至少选择 2 个")}
          </ThemedText>
        </View>
      )}

      {/* Merge Mode Start Button */}
      {!isSelectingMerge && tags.length >= 2 && (
        <PressableScale
          style={styles.mergeStartButton}
          onPress={startMergeMode}
          pressedScale={0.99}
          accessibilityLabel={t("合并标签")}
        >
          <FontAwesome6 name="code-merge" size={IconSize.sm} color={theme.accent} />
          <ThemedText variant="smallMedium" color={theme.accent}>
            {t("合并标签")}
          </ThemedText>
        </PressableScale>
      )}

      {/* List */}
      <FlatList
        data={tags}
        renderItem={renderTagItem}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          isLoading ? (
            <View>
              {[0, 1, 2, 3].map(index => (
                <View key={index} style={styles.skeletonRow}>
                  <Skeleton width={10} height={10} radius={5} />
                  <Skeleton width="46%" height={14} />
                  <Skeleton width="18%" height={10} />
                </View>
              ))}
            </View>
          ) : (
            <EmptyState
              icon="tags"
              title={t("暂无标签")}
              actionLabel={t("新建")}
              onAction={handleAddTag}
            />
          )
        }
      />

      {/* Edit/Create Modal */}
      <MotionModal
        visible={modalVisible}
        onRequestClose={() => {
          if (!isSavingTag) setModalVisible(false);
        }}
        panelStyle={[styles.modalPanel, { backgroundColor: theme.surfaceRaised }]}
      >
        <ThemedText variant="h4" color={theme.textPrimary}>
          {editingTag ? t("编辑标签") : t("新建标签")}
        </ThemedText>
        <TextField
          value={tagName}
          onChangeText={setTagName}
          placeholder={t("请输入标签名称")}
          autoFocus
          onSubmitEditing={() => { void handleSaveTag(); }}
        />
        <View style={styles.modalActions}>
          <Button
            label={t("取消")}
            variant="secondary"
            onPress={() => setModalVisible(false)}
            style={styles.modalAction}
            disabled={isSavingTag}
          />
          <Button
            label={t("确定")}
            onPress={() => { void handleSaveTag(); }}
            style={styles.modalAction}
            loading={isSavingTag}
          />
        </View>
      </MotionModal>

      {/* Merge Modal */}
      <MotionModal
        visible={mergeModalVisible}
        onRequestClose={() => {
          if (!isMerging) setMergeModalVisible(false);
        }}
        panelStyle={[styles.modalPanel, { backgroundColor: theme.surfaceRaised }]}
      >
        <View style={styles.modalHeader}>
          <ThemedText variant="h4" color={theme.textPrimary}>
            {t("选择目标标签")}
          </ThemedText>
          <ThemedText variant="small" color={theme.textMuted}>
            {t("其他选中的标签将合并到此标签")}
          </ThemedText>
        </View>

        <ScrollView style={styles.mergeList}>
          {selectedTagsData.map(tag => (
            <PressableScale
              key={tag.id}
              style={styles.mergeItem}
              onPress={() => { void handleMerge(tag.id); }}
              disabled={isMerging}
              pressedScale={0.99}
              accessibilityLabel={tag.name}
            >
              <View style={styles.mergeItemLeft}>
                <View style={[styles.tagDot, { backgroundColor: getTagColor(tag.name) }]} />
                <ThemedText variant="body" color={theme.textPrimary} numberOfLines={1}>
                  {tag.name}
                </ThemedText>
              </View>
              <ThemedText variant="caption" color={theme.textMuted}>
                {t("{count} 张票据", { count: tag.ticketCount })}
              </ThemedText>
            </PressableScale>
          ))}
        </ScrollView>

        <Button
          label={t("取消")}
          variant="secondary"
          onPress={() => setMergeModalVisible(false)}
          disabled={isMerging}
          fullWidth
        />
      </MotionModal>

      {/* Delete Confirm */}
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={t("删除确认")}
        message={pendingDelete
          ? t("确定要删除标签\"{name}\"吗？该标签将从 {count} 张票据上移除，票据本身不会删除。", { name: pendingDelete.name, count: pendingDelete.ticketCount })
          : undefined}
        confirmLabel={t("删除")}
        cancelLabel={t("取消")}
        destructive
        onConfirm={() => { void confirmDeleteTag(); }}
        onCancel={() => setPendingDelete(null)}
      />
    </Screen>
  );
}
