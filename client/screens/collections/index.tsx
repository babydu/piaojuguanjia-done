import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  Modal,
  TextInput,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useFocusEffect } from 'expo-router';
import { unifiedStorageService } from '@/services/local-storage/UnifiedStorageService';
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
  const router = useSafeRouter();

  const [collections, setCollections] = useState<Collection[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalVisible, setModalVisible] = useState(false);
  const [editingCollection, setEditingCollection] = useState<Collection | null>(null);
  const [collectionName, setCollectionName] = useState('');

  const fetchCollections = useCallback(async () => {
    setIsLoading(true);
    try {
      // 使用统一存储服务获取合集列表
      const collectionsData = await unifiedStorageService.getCollections();
      setCollections(collectionsData.map(c => ({
        id: c.id,
        name: c.name,
        ticketCount: c.ticketCount ?? 0,
        createdAt: c.createdAt,
      })));
    } catch (error) {
      console.error('获取合集列表失败:', error);
    } finally {
      setIsLoading(false);
    }
  }, []);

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

  const handleDeleteCollection = (collection: Collection) => {
    Alert.alert(
      t("删除确认"),
      t("确定要删除合集\"{name}\"吗？", { name: collection.name }),
      [
        { text: t("取消"), style: 'cancel' },
        {
          text: t("删除"),
          style: 'destructive',
          onPress: async () => {
            try {
              // 使用统一存储服务删除合集
              await unifiedStorageService.deleteCollection(collection.id);
              fetchCollections();
            } catch (error) {
              console.error('删除合集失败:', error);
              Alert.alert(t("错误"), t("删除失败，请重试"));
            }
          },
        },
      ]
    );
  };

  const handleSaveCollection = async () => {
    if (!collectionName.trim()) {
      Alert.alert(t("错误"), t("合集名称不能为空"));
      return;
    }

    try {
      if (editingCollection) {
        // 编辑模式下更新合集
        await unifiedStorageService.updateCollection(editingCollection.id, collectionName.trim());
      } else {
        // 创建模式下创建新合集
        await unifiedStorageService.createCollection(collectionName.trim());
      }
      setModalVisible(false);
      fetchCollections();
    } catch (error) {
      console.error('保存合集失败:', error);
      Alert.alert(t("错误"), t("保存失败，请重试"));
    }
  };

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity style={styles.backButton} onPress={() => router.back()}>
          <FontAwesome6 name="arrow-left" size={20} color={theme.textPrimary} />
        </TouchableOpacity>
        <ThemedText variant="h4" color={theme.textPrimary} style={styles.headerTitle}>
          {t("合集管理")}</ThemedText>
        <TouchableOpacity style={styles.addButton} onPress={handleAddCollection}>
          <ThemedText variant="smallMedium" color={theme.buttonPrimaryText}>
            {t("新建")}</ThemedText>
        </TouchableOpacity>
      </View>

      {/* List */}
      <ScrollView contentContainerStyle={styles.listContent}>
        {isLoading ? (
          <ActivityIndicator size="large" color={theme.primary} style={{ marginTop: 20 }} />
        ) : collections.length > 0 ? (
          collections.map(collection => (
            <View key={collection.id} style={styles.collectionItem}>
              <View style={styles.collectionInfo}>
                <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.collectionName}>
                  {collection.name}
                </ThemedText>
                <ThemedText variant="caption" color={theme.textMuted} style={styles.collectionCount}>
                  {t("{count} 张票据", { count: collection.ticketCount })}</ThemedText>
              </View>
              <View style={styles.collectionActions}>
                <TouchableOpacity style={styles.actionButton} onPress={() => handleEditCollection(collection)}>
                  <FontAwesome6 name="pen" size={16} color={theme.primary} />
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionButton} onPress={() => handleDeleteCollection(collection)}>
                  <FontAwesome6 name="trash" size={16} color={theme.error} />
                </TouchableOpacity>
              </View>
            </View>
          ))
        ) : (
          <View style={styles.emptyState}>
            <FontAwesome6 name="folder" size={64} color={theme.textMuted} />
            <ThemedText variant="body" color={theme.textMuted} style={styles.emptyStateText}>
              {t("暂无合集")}</ThemedText>
          </View>
        )}
      </ScrollView>

      {/* Modal */}
      <Modal
        visible={modalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <ThemedText variant="h4" color={theme.textPrimary} style={styles.modalTitle}>
              {editingCollection ? t("编辑合集") : t("新建合集")}
            </ThemedText>
            <TextInput
              style={styles.modalInput}
              placeholder={t("请输入合集名称")}
              placeholderTextColor={theme.textMuted}
              value={collectionName}
              onChangeText={setCollectionName}
              autoFocus
            />
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => setModalVisible(false)}
              >
                <ThemedText variant="body" color={theme.textPrimary} style={styles.cancelButtonText}>
                  {t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton]}
                onPress={handleSaveCollection}
              >
                <ThemedText variant="body" color={theme.buttonPrimaryText} style={styles.confirmButtonText}>
                  {t("确定")}</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </Screen>
  );
}
