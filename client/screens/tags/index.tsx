import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  Modal,
  TextInput,
  ActivityIndicator,
  Alert,
  FlatList,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useFocusEffect } from 'expo-router';
import Toast from 'react-native-toast-message';
import { unifiedStorageService } from '@/services/local-storage';
import { subscribePrivacySession } from '@/services/security/PrivacySession';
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
  const router = useSafeRouter();
  const [tags, setTags] = useState<Tag[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [mergeModalVisible, setMergeModalVisible] = useState(false);
  const [editingTag, setEditingTag] = useState<Tag | null>(null);
  const [tagName, setTagName] = useState('');
  const [, setPrivacyRevision] = useState(0);
  
  // 合并相关状态
  const [isSelectingMerge, setIsSelectingMerge] = useState(false);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [isMerging, setIsMerging] = useState(false);
  const [isSavingTag, setIsSavingTag] = useState(false);

  const fetchTags = useCallback(async () => {
    setIsLoading(true);
    try {
      const localTags = await unifiedStorageService.getTags();
      setTags(localTags.map(tag => ({ id: tag.id, name: tag.name, ticketCount: tag.count })));
    } catch (error) {
      console.error('获取标签列表失败:', error);
    } finally {
      setIsLoading(false);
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
    if (isSelectingMerge) {
      toggleTagSelection(tag.id);
    } else {
      setEditingTag(tag);
      setTagName(tag.name);
      setModalVisible(true);
    }
  };

  const handleDeleteTag = (tag: Tag) => {
    Alert.alert(
      t("删除确认"),
      t("确定要删除标签\"{name}\"吗？该标签将从 {count} 张票据上移除，票据本身不会删除。", { name: tag.name, count: tag.ticketCount }),
      [
        { text: t("取消"), style: 'cancel' },
        { text: t("删除"), style: 'destructive', onPress: () => void deleteTag(tag) },
      ]
    );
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
      <TouchableOpacity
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
        accessibilityRole={isSelectingMerge ? 'checkbox' : 'button'}
        accessibilityState={isSelectingMerge ? { selected: isSelected } : undefined}
        accessibilityLabel={t("{name}，{count} 张票据", { name: item.name, count: item.ticketCount })}
      >
        <View style={styles.tagInfo}>
          {isSelectingMerge && (
            <View style={[styles.checkbox, isSelected && styles.checkboxSelected]}>
              {isSelected && (
                <FontAwesome6 name="check" size={12} color={theme.buttonPrimaryText} />
              )}
            </View>
          )}
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.tagName}>
            {item.name}
          </ThemedText>
          <ThemedText variant="caption" color={theme.textMuted} style={styles.tagCount}>
            {t("{count} 张票据", { count: item.ticketCount })}</ThemedText>
        </View>
        {!isSelectingMerge && (
          <View style={styles.tagActions}>
            <TouchableOpacity
              style={styles.actionButton}
              onPress={() => handleEditTag(item)}
              accessibilityRole="button"
              accessibilityLabel={t("编辑标签")}
            >
              <FontAwesome6 name="pen" size={16} color={theme.primary} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.actionButton}
              onPress={() => handleDeleteTag(item)}
              accessibilityRole="button"
              accessibilityLabel={t("删除标签")}
            >
              <FontAwesome6 name="trash" size={16} color={theme.error} />
            </TouchableOpacity>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  const selectedTagsData = tags.filter(t => selectedTags.includes(t.id));

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.backButton}
          accessibilityRole="button"
          accessibilityLabel={isSelectingMerge ? t("取消") : t("返回")}
          onPress={isSelectingMerge ? cancelMergeMode : () => router.back()}
        >
          <FontAwesome6 
            name={isSelectingMerge ? 'xmark' : 'arrow-left'} 
            size={20} 
            color={theme.textPrimary} 
          />
        </TouchableOpacity>
        <ThemedText variant="h4" color={theme.textPrimary} style={styles.headerTitle}>
          {isSelectingMerge ? t("选择要合并的标签") : t("标签管理")}
        </ThemedText>
        {isSelectingMerge ? (
          <TouchableOpacity 
            style={styles.mergeButton} 
            onPress={openMergeModal}
            disabled={selectedTags.length < 2}
          >
            <ThemedText 
              variant="smallMedium" 
              color={selectedTags.length >= 2 ? theme.buttonPrimaryText : theme.textMuted}
            >
              {t("合并({count})", { count: selectedTags.length })}
            </ThemedText>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={styles.addButton} onPress={handleAddTag}>
            <ThemedText variant="smallMedium" color={theme.buttonPrimaryText}>
              {t("新建")}</ThemedText>
          </TouchableOpacity>
        )}
      </View>

      {/* Merge Mode Hint */}
      {isSelectingMerge && (
        <View style={styles.mergeHint}>
          <ThemedText variant="small" color={theme.textSecondary}>
            {t("点击选择要合并的标签，至少选择 2 个")}</ThemedText>
        </View>
      )}

      {/* Merge Mode Start Button */}
      {!isSelectingMerge && tags.length >= 2 && (
        <TouchableOpacity style={styles.mergeStartButton} onPress={startMergeMode}>
          <FontAwesome6 name="code-merge" size={16} color={theme.primary} />
          <ThemedText variant="small" color={theme.primary} style={{ marginLeft: 8 }}>
            {t("合并标签")}</ThemedText>
        </TouchableOpacity>
      )}

      {/* List */}
      <FlatList
        data={tags}
        renderItem={renderTagItem}
        keyExtractor={item => item.id}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          isLoading ? (
            <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 20 }} />
          ) : (
            <View style={styles.emptyState}>
              <FontAwesome6 name="tags" size={64} color={theme.textMuted} />
              <ThemedText variant="body" color={theme.textMuted} style={styles.emptyStateText}>
                {t("暂无标签")}</ThemedText>
            </View>
          )
        }
      />

      {/* Edit/Create Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <ThemedText variant="h4" color={theme.textPrimary} style={styles.modalTitle}>
              {editingTag ? t("编辑标签") : t("新建标签")}
            </ThemedText>
            <TextInput
              style={styles.modalInput}
              placeholder={t("请输入标签名称")}
              placeholderTextColor={theme.textMuted}
              value={tagName}
              onChangeText={setTagName}
              autoFocus
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => setModalVisible(false)}
              >
                <ThemedText variant="body" color={theme.textPrimary}>
                  {t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton, isSavingTag && styles.modalButtonDisabled]}
                onPress={handleSaveTag}
                disabled={isSavingTag}
              >
                {isSavingTag ? (
                  <ActivityIndicator size="small" color={theme.buttonPrimaryText} />
                ) : (
                  <ThemedText variant="body" color={theme.buttonPrimaryText}>
                    {t("确定")}</ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Merge Modal */}
      <Modal
        visible={mergeModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setMergeModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.mergeModalContent}>
            <ThemedText variant="h4" color={theme.textPrimary} style={styles.modalTitle}>
              {t("选择目标标签")}</ThemedText>
            <ThemedText variant="small" color={theme.textMuted} style={{ marginBottom: 16 }}>
              {t("其他选中的标签将合并到此标签")}</ThemedText>
            
            <ScrollView style={styles.mergeList}>
              {selectedTagsData.map(tag => (
                <TouchableOpacity
                  key={tag.id}
                  style={styles.mergeItem}
                  onPress={() => handleMerge(tag.id)}
                  disabled={isMerging}
                >
                  <ThemedText variant="body" color={theme.textPrimary}>
                    {tag.name}
                  </ThemedText>
                  <ThemedText variant="caption" color={theme.textMuted}>
                    {t("{count} 张票据", { count: tag.ticketCount })}</ThemedText>
                </TouchableOpacity>
              ))}
            </ScrollView>

            <TouchableOpacity
              style={[styles.modalButton, styles.cancelButton, { marginTop: 16 }]}
              onPress={() => setMergeModalVisible(false)}
            >
              <ThemedText variant="body" color={theme.textPrimary}>
                {t("取消")}</ThemedText>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}
