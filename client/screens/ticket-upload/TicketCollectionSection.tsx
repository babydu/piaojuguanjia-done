import React, { useMemo } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import type { Theme } from '@/constants/theme';
import { createStyles } from './styles';

export interface TicketCollectionOption {
  id: string;
  name: string;
}

interface Props {
  mode?: 'all' | 'selectorOnly' | 'modalsOnly';
  theme: Theme;
  collections: TicketCollectionOption[];
  selectedCollection?: TicketCollectionOption;
  collectionId: string | null;
  collectionModalVisible: boolean;
  newCollectionModalVisible: boolean;
  newCollectionName: string;
  isCreatingCollection: boolean;
  onOpenCollectionModal: () => void;
  onCloseCollectionModal: () => void;
  onSelectCollection: (id: string | null) => void;
  onOpenNewCollectionModal: () => void;
  onCloseNewCollectionModal: () => void;
  onNewCollectionNameChange: (name: string) => void;
  onCreateCollection: () => void;
}

/** 合集选择入口及两个受控弹层；创建请求和存储刷新仍由上传页处理。 */
export function TicketCollectionSection({
  mode = 'all',
  theme,
  collections,
  selectedCollection,
  collectionId,
  collectionModalVisible,
  newCollectionModalVisible,
  newCollectionName,
  isCreatingCollection,
  onOpenCollectionModal,
  onCloseCollectionModal,
  onSelectCollection,
  onOpenNewCollectionModal,
  onCloseNewCollectionModal,
  onNewCollectionNameChange,
  onCreateCollection,
}: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <>
      {mode !== 'modalsOnly' && (
      <View style={styles.section}>
        <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
          {t("合集（可选）")}
        </ThemedText>

        <TouchableOpacity style={styles.collectionSelector} onPress={onOpenCollectionModal}>
          {selectedCollection ? (
            <>
              <FontAwesome6 name="folder" size={16} color={theme.accent} />
              <ThemedText variant="body" color={theme.textPrimary} style={{ marginLeft: 8 }}>
                {selectedCollection.name}
              </ThemedText>
            </>
          ) : (
            <>
              <FontAwesome6 name="folder-plus" size={16} color={theme.textMuted} />
              <ThemedText variant="body" color={theme.textMuted} style={{ marginLeft: 8 }}>
                {t("选择合集（可选）")}
              </ThemedText>
            </>
          )}
          <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} style={{ marginLeft: 'auto' }} />
        </TouchableOpacity>
      </View>
      )}

      {mode !== 'selectorOnly' && (
      <>
      <Modal visible={collectionModalVisible} transparent animationType="slide" onRequestClose={onCloseCollectionModal}>
        <Pressable style={styles.modalOverlay} onPress={onCloseCollectionModal}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <ThemedText variant="h4" color={theme.textPrimary}>{t("选择合集")}</ThemedText>
              <TouchableOpacity onPress={onCloseCollectionModal}>
                <FontAwesome6 name="xmark" size={20} color={theme.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView>
              <TouchableOpacity
                style={styles.collectionItem}
                onPress={() => {
                  onSelectCollection(null);
                  onCloseCollectionModal();
                }}
              >
                <FontAwesome6 name="folder-minus" size={20} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textMuted} style={{ marginLeft: 12 }}>
                  {t("不选择合集")}
                </ThemedText>
              </TouchableOpacity>

              {collections.map(collection => (
                <TouchableOpacity
                  key={collection.id}
                  style={[styles.collectionItem, collectionId === collection.id && styles.collectionItemActive]}
                  onPress={() => {
                    onSelectCollection(collection.id);
                    onCloseCollectionModal();
                  }}
                >
                  <FontAwesome6
                    name="folder"
                    size={20}
                    color={collectionId === collection.id ? theme.accent : theme.textMuted}
                  />
                  <ThemedText
                    variant="body"
                    color={collectionId === collection.id ? theme.accent : theme.textPrimary}
                    style={{ marginLeft: 12 }}
                  >
                    {collection.name}
                  </ThemedText>
                  {collectionId === collection.id && (
                    <FontAwesome6 name="check" size={16} color={theme.accent} style={{ marginLeft: 'auto' }} />
                  )}
                </TouchableOpacity>
              ))}
            </ScrollView>

            <TouchableOpacity
              style={styles.createNewBtn}
              onPress={onOpenNewCollectionModal}
            >
              <FontAwesome6 name="plus" size={16} color={theme.onAccent} />
              <ThemedText variant="bodyMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
                {t("创建新合集")}
              </ThemedText>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>

      <Modal visible={newCollectionModalVisible} transparent animationType="fade" onRequestClose={onCloseNewCollectionModal}>
        <Pressable style={styles.modalOverlay} onPress={onCloseNewCollectionModal}>
          <View style={styles.createModalContent}>
            <ThemedText variant="h4" color={theme.textPrimary}>{t("创建合集")}</ThemedText>
            <TextInput
              style={styles.createInput}
              value={newCollectionName}
              onChangeText={onNewCollectionNameChange}
              placeholder={t("输入合集名称")}
              placeholderTextColor={theme.textMuted}
              autoFocus
            />
            <View style={styles.createModalBtns}>
              <TouchableOpacity style={styles.createModalCancelBtn} onPress={onCloseNewCollectionModal}>
                <ThemedText variant="body" color={theme.textSecondary}>{t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.createModalConfirmBtn, isCreatingCollection && { opacity: 0.6 }]}
                onPress={onCreateCollection}
                disabled={isCreatingCollection}
              >
                {isCreatingCollection ? (
                  <ActivityIndicator size="small" color={theme.onAccent} />
                ) : (
                  <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("创建")}</ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </Pressable>
      </Modal>
      </>
      )}
    </>
  );
}
