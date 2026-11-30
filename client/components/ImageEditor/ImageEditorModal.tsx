import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  View,
  Modal,
  TouchableOpacity,
  ActivityIndicator,
  Dimensions,
  Alert,
  Platform,
  StyleSheet,
  Pressable,
  PanResponder,
} from 'react-native';
import Slider from '@react-native-community/slider';
import { FontAwesome6 } from '@expo/vector-icons';
import * as ImageManipulator from 'expo-image-manipulator';
import * as FileSystem from 'expo-file-system/legacy';
import { Image } from 'expo-image';
import Animated, {
  useSharedValue,
  useAnimatedStyle,
  withSpring,
} from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { Spacing, BorderRadius } from '@/constants/theme';
import { calculateCropBounds, createInsetCropQuad, isValidPerspectiveQuad, moveCropCorner, type CropCorner, type PixelQuad } from './crop-utils';
import { canRectifyPerspectiveImage, enhancePerspectiveImage, rectifyPerspectiveImage } from '@/services/image/NativePerspectiveImage';

const SCREEN_WIDTH = Dimensions.get('window').width;
const SCREEN_HEIGHT = Dimensions.get('window').height;
const DEFAULT_ENHANCEMENT_STRENGTH = 65;

type EditorPhase = 'detecting' | 'edge-confirm' | 'editing' | 'processing';

function getImageProcessingErrorMessage(error: unknown, fallback: string): string {
  const nativeError = error as { code?: string; message?: string } | null;
  if (nativeError?.code === 'ERR_PERSPECTIVE_MEMORY' || nativeError?.code === 'ERR_ENHANCE_MEMORY') {
    return '图片尺寸超出当前设备的处理范围，请使用较小图片后重试';
  }
  return nativeError?.message || fallback;
}

interface ImageEditorModalProps {
  visible: boolean;
  imageUri: string;
  onClose: () => void;
  onSave: (editedUri: string) => void;
  mode?: 'ticket' | 'avatar';
}

// 四个裁剪角点以原图像素保存，Android 导出时保持四点透视关系。
export function ImageEditorModal({
  visible,
  imageUri,
  onClose,
  onSave,
  mode = 'ticket',
}: ImageEditorModalProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  const [phase, setPhase] = useState<EditorPhase>('detecting');
  const [processingText, setProcessingText] = useState(t("正在准备裁剪..."));
  const [currentUri, setCurrentUri] = useState(imageUri);
  const [originalUri, setOriginalUri] = useState(imageUri);
  const [enhancementBaseUri, setEnhancementBaseUri] = useState<string | null>(null);
  const [enhancementStrength, setEnhancementStrength] = useState(DEFAULT_ENHANCEMENT_STRENGTH);
  const [imageSize, setImageSize] = useState({ width: 1, height: 1 });
  const imageSizeRef = useRef(imageSize);
  const originalImageSizeRef = useRef(imageSize);
  const [canvasSize, setCanvasSize] = useState({ width: SCREEN_WIDTH - 40, height: SCREEN_HEIGHT * 0.45 });

  // 只跟踪本编辑器生成的缓存副本；用户传入的原图永远不加入清理集合。
  const ownedTempUrisRef = useRef(new Set<string>());
  const mountedRef = useRef(true);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const deleteOwnedTempUri = useCallback((uri: string) => {
    if (!ownedTempUrisRef.current.delete(uri)) return;
    void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
  }, []);
  const rememberGeneratedUri = useCallback((uri: string, sourceUri: string) => {
    if (uri !== sourceUri) ownedTempUrisRef.current.add(uri);
    if (!mountedRef.current) deleteOwnedTempUri(uri);
  }, [deleteOwnedTempUri]);
  const cleanupOwnedTempUris = useCallback(async (keepUri?: string) => {
    const uris = [...ownedTempUrisRef.current];
    ownedTempUrisRef.current.clear();
    await Promise.all(uris.filter(uri => uri !== keepUri).map(uri =>
      FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined),
    ));
  }, []);
  const handleClose = useCallback(() => {
    void cleanupOwnedTempUris();
    onCloseRef.current();
  }, [cleanupOwnedTempUris]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      void cleanupOwnedTempUris();
    };
  }, [cleanupOwnedTempUris]);

  // 每个角点以原图像素保存，预览层只负责显示坐标映射。
  const [cropQuad, setCropQuad] = useState<PixelQuad>({
    tl: { x: 0, y: 0 }, tr: { x: 1, y: 0 }, br: { x: 1, y: 1 }, bl: { x: 0, y: 1 },
  });
  

  // 缩放和平移 - 使用 SharedValue
  const zoomScale = useSharedValue(1);
  const zoomSavedScale = useSharedValue(1);
  const zoomTranslateX = useSharedValue(0);
  const zoomTranslateY = useSharedValue(0);
  const zoomSavedTranslateX = useSharedValue(0);
  const zoomSavedTranslateY = useSharedValue(0);

  // 角点拖拽状态 - 使用 ref 存储起始位置
  const dragStartRef = useRef<PixelQuad>({
    tl: { x: 0, y: 0 }, tr: { x: 1, y: 0 }, br: { x: 1, y: 1 }, bl: { x: 0, y: 1 },
  });
  const cornerRef = useRef<CropCorner | null>(null);

  // 坐标只信任 ImageManipulator 的输出尺寸，避免 EXIF 方向导致预览与裁剪坐标系分离。
  const applyImageDimensions = useCallback((width: number, height: number): boolean => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
      return false;
    }
    const size = { width, height };
    setImageSize(size);
    imageSizeRef.current = size;
    const aspectRatio = width / height;
    let displayWidth = SCREEN_WIDTH - Spacing.lg * 2;
    let displayHeight = displayWidth / aspectRatio;
    const maxHeight = SCREEN_HEIGHT * 0.45;
    if (displayHeight > maxHeight) {
      displayHeight = maxHeight;
      displayWidth = displayHeight * aspectRatio;
    }
    setCanvasSize({ width: displayWidth, height: displayHeight });
    return true;
  }, []);

  const normalizeImage = useCallback(async (uri: string) => {
    const result = await ImageManipulator.manipulateAsync(
      uri,
      [],
      { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
    );
    return applyImageDimensions(result.width, result.height) ? result : null;
  }, [applyImageDimensions]);

  // 本地编辑从默认边框开始，图片内容始终留在设备上。
  const detectEdgesInternal = useCallback(() => {
    setPhase('detecting');
    setProcessingText(t("正在准备手动裁剪..."));
    const { width, height } = imageSizeRef.current;
    setCropQuad(createInsetCropQuad(width, height));
    setPhase('edge-confirm');
  }, [t]);

  // 重置缩放
  const resetZoom = useCallback(() => {
    zoomScale.value = withSpring(1);
    zoomSavedScale.value = 1;
    zoomTranslateX.value = withSpring(0);
    zoomTranslateY.value = withSpring(0);
    zoomSavedTranslateX.value = 0;
    zoomSavedTranslateY.value = 0;
  }, [zoomSavedScale, zoomSavedTranslateX, zoomSavedTranslateY, zoomScale, zoomTranslateX, zoomTranslateY]);

  // 等待真实尺寸就绪后再显示裁剪框，避免初始 1x1 占位尺寸参与裁剪计算。
  useEffect(() => {
    let active = true;
    if (visible) {
      resetZoom();
      setEnhancementBaseUri(null);
      setEnhancementStrength(DEFAULT_ENHANCEMENT_STRENGTH);
      setPhase('detecting');
      void (async () => {
        let normalized: ImageManipulator.ImageResult | null = null;
        try {
          normalized = await normalizeImage(imageUri);
          if (normalized) rememberGeneratedUri(normalized.uri, imageUri);
        } catch {
          if (active) setProcessingText(t("无法读取图片尺寸"));
        }
        if (!active) return;
        if (!normalized) {
          Alert.alert(t("无法打开图片"), t("请重新选择图片后再编辑"));
          handleClose();
          return;
        }
        setCurrentUri(normalized.uri);
        setOriginalUri(normalized.uri);
        originalImageSizeRef.current = imageSizeRef.current;
        detectEdgesInternal();
      })();
    }
    return () => { active = false; };
  }, [detectEdgesInternal, handleClose, imageUri, normalizeImage, rememberGeneratedUri, resetZoom, t, visible]);

  // 缩放动画样式 - 用于图片容器
  const zoomAnimatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: zoomTranslateX.value },
      { translateY: zoomTranslateY.value },
      { scale: zoomScale.value },
    ],
  }));

  // 原图像素四角引用，用于在 PanResponder 中访问最新值。
  const cropQuadRef = useRef(cropQuad);
  const canvasSizeRef = useRef(canvasSize);
  const zoomScaleRef = useRef(zoomScale);
  
  // 同步 ref
  useEffect(() => {
    cropQuadRef.current = cropQuad;
  }, [cropQuad]);
  
  useEffect(() => {
    canvasSizeRef.current = canvasSize;
  }, [canvasSize]);
  
  useEffect(() => {
    zoomScaleRef.current = zoomScale;
  }, [zoomScale]);

  // 创建角点拖拽 PanResponder - 使用 ref 避免依赖 state 导致重新创建
  const createCornerPanResponder = useCallback((corner: CropCorner) => {
    let pinchInitialScale = 1;
    let pinchInitialDistance = 0;
    const distance = (touches: readonly { pageX: number; pageY: number }[]) => {
      const [first, second] = touches;
      return Math.hypot(second.pageX - first.pageX, second.pageY - first.pageY);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderGrant: () => {
        cornerRef.current = corner;
        const quad = cropQuadRef.current;
        dragStartRef.current = {
          tl: { ...quad.tl }, tr: { ...quad.tr }, br: { ...quad.br }, bl: { ...quad.bl },
        };
      },
      onPanResponderMove: (event, gestureState) => {
        const touches = event.nativeEvent.touches;
        if (touches.length === 2) {
          if (pinchInitialDistance === 0) {
            pinchInitialScale = zoomSavedScale.value;
            pinchInitialDistance = distance(touches);
          }
          if (pinchInitialDistance > 0) {
            zoomScale.value = Math.max(1, Math.min(4, pinchInitialScale * (distance(touches) / pinchInitialDistance)));
          }
          cornerRef.current = null;
          return;
        }
        if (!cornerRef.current) return;
        
        const cw = canvasSizeRef.current.width || 1;
        const ch = canvasSizeRef.current.height || 1;
        const scale = zoomScaleRef.current.value || 1;
        
        const { width: imageWidth, height: imageHeight } = imageSizeRef.current;
        const start = dragStartRef.current;
        const startX = start[corner].x;
        const startY = start[corner].y;
        const targetX = startX + (gestureState.dx / scale) * (imageWidth / cw);
        const targetY = startY + (gestureState.dy / scale) * (imageHeight / ch);
        setCropQuad(moveCropCorner(start, cornerRef.current, targetX, targetY, imageWidth, imageHeight));
      },
      onPanResponderRelease: () => {
        if (pinchInitialDistance > 0) zoomSavedScale.value = zoomScale.value;
        pinchInitialDistance = 0;
        cornerRef.current = null;
      },
      onPanResponderTerminate: () => {
        if (pinchInitialDistance > 0) zoomSavedScale.value = zoomScale.value;
        pinchInitialDistance = 0;
        cornerRef.current = null;
      },
    });
  }, [zoomSavedScale, zoomScale]);

  // 四个角的 PanResponder - 使用 useMemo 避免重新创建
  const tlPanResponder = useMemo(() => createCornerPanResponder('tl'), [createCornerPanResponder]);
  const trPanResponder = useMemo(() => createCornerPanResponder('tr'), [createCornerPanResponder]);
  const brPanResponder = useMemo(() => createCornerPanResponder('br'), [createCornerPanResponder]);
  const blPanResponder = useMemo(() => createCornerPanResponder('bl'), [createCornerPanResponder]);

  // 缩放手势（双指缩放）
  const pinchPanResponder = useMemo(() => {
    let initialScale = 1;
    let initialDistance = 0;
    const distance = (touches: readonly { pageX: number; pageY: number }[]) => {
      const [first, second] = touches;
      return Math.hypot(second.pageX - first.pageX, second.pageY - first.pageY);
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: event => event.nativeEvent.touches.length === 2,
      onMoveShouldSetPanResponder: event => event.nativeEvent.touches.length === 2,
      onMoveShouldSetPanResponderCapture: event => event.nativeEvent.touches.length === 2,
      onPanResponderGrant: event => {
        initialScale = zoomSavedScale.value;
        initialDistance = distance(event.nativeEvent.touches);
      },
      onPanResponderMove: event => {
        if (event.nativeEvent.touches.length === 2 && initialDistance > 0) {
          const scale = initialScale * (distance(event.nativeEvent.touches) / initialDistance);
          zoomScale.value = Math.max(1, Math.min(4, scale));
        }
      },
      onPanResponderRelease: () => {
        zoomSavedScale.value = zoomScale.value;
      },
    });
  }, [zoomScale, zoomSavedScale]);

  // 确认边框
  const handleConfirmEdges = useCallback(async () => {
    setPhase('processing');
    setProcessingText(t("正在透视矫正..."));
    let errorTitle = t("裁剪失败");

    try {
      const { width: imageWidth, height: imageHeight } = imageSizeRef.current;
      if (imageWidth < 2 || imageHeight < 2) throw new Error(t("图片尺寸无效"));
      if (!isValidPerspectiveQuad(cropQuad, imageWidth, imageHeight)) {
        throw new Error(t("边框需要保持为不交叉的四边形"));
      }
      if (mode === 'ticket' && canRectifyPerspectiveImage()) {
        errorTitle = t("透视矫正失败");
        const baseResult = await rectifyPerspectiveImage(originalUri, cropQuad, imageWidth, imageHeight);
        rememberGeneratedUri(baseResult.uri, originalUri);
        if (!mountedRef.current) return;
        setEnhancementBaseUri(baseResult.uri);
        setEnhancementStrength(0);
        setCurrentUri(baseResult.uri);
        applyImageDimensions(baseResult.width, baseResult.height);
        setPhase('editing');
        return;
      }
      const result = await ImageManipulator.manipulateAsync(
          originalUri,
          [{ crop: calculateCropBounds(cropQuad, imageWidth, imageHeight) }],
          { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG },
      );
      rememberGeneratedUri(result.uri, originalUri);
      if (!mountedRef.current) return;
      setEnhancementBaseUri(null);
      setEnhancementStrength(0);
      if (result.width < 2 || result.height < 2) throw new Error(t("裁剪输出尺寸异常"));
      setCurrentUri(result.uri);
      applyImageDimensions(result.width, result.height);
      setPhase('editing');
    } catch (error) {
      Alert.alert(errorTitle, t(getImageProcessingErrorMessage(error, t("请调整边框后重试"))));
      setPhase('edge-confirm');
    }
  }, [applyImageDimensions, cropQuad, mode, originalUri, rememberGeneratedUri, t]);

  const applyEnhancement = useCallback(async (strength: number) => {
    if (!enhancementBaseUri || mode !== 'ticket' || !canRectifyPerspectiveImage()) return;
    const normalizedStrength = Math.max(0, Math.min(100, Math.round(strength)));
    setEnhancementStrength(normalizedStrength);
    if (normalizedStrength === 0) {
      setCurrentUri(enhancementBaseUri);
      setPhase('editing');
      return;
    }
    setPhase('processing');
    setProcessingText(t("正在调整票据增强..."));
    try {
      const result = await enhancePerspectiveImage(enhancementBaseUri, normalizedStrength);
      rememberGeneratedUri(result.uri, enhancementBaseUri);
      if (!mountedRef.current) return;
      setCurrentUri(result.uri);
      applyImageDimensions(result.width, result.height);
      setPhase('editing');
    } catch (error) {
      Alert.alert(t("图片增强失败"), t(getImageProcessingErrorMessage(error, t("请降低增强幅度后重试"))));
      setPhase('editing');
    }
  }, [applyImageDimensions, enhancementBaseUri, mode, rememberGeneratedUri, t]);

  const handleSkipEdgeConfirm = useCallback(() => {
    setEnhancementBaseUri(mode === 'ticket' && canRectifyPerspectiveImage() ? originalUri : null);
    setEnhancementStrength(0);
    setPhase('editing');
  }, [mode, originalUri]);

  const handleResetEdges = useCallback(() => {
    const { width, height } = imageSizeRef.current;
    setCropQuad(createInsetCropQuad(width, height));
  }, []);

  const handleRotate90 = useCallback(async () => {
    setPhase('processing');
    setProcessingText(t("正在旋转..."));
    try {
      const result = await ImageManipulator.manipulateAsync(
        currentUri, [{ rotate: 90 }],
        { compress: 0.9, format: ImageManipulator.SaveFormat.JPEG }
      );
      rememberGeneratedUri(result.uri, currentUri);
      if (!mountedRef.current) return;
      if (enhancementBaseUri) {
        const baseResult = await ImageManipulator.manipulateAsync(
          enhancementBaseUri, [{ rotate: 90 }],
          { compress: 1, format: ImageManipulator.SaveFormat.JPEG },
        );
        rememberGeneratedUri(baseResult.uri, enhancementBaseUri);
        if (!mountedRef.current) return;
        setEnhancementBaseUri(baseResult.uri);
      }
      setCurrentUri(result.uri);
      applyImageDimensions(result.width, result.height);
    } catch {
      Alert.alert(t("旋转失败"), t("请重试"));
    } finally {
      setPhase('editing');
    }
  }, [applyImageDimensions, currentUri, enhancementBaseUri, rememberGeneratedUri, t]);

  const handleReset = useCallback(async () => {
    setCurrentUri(originalUri);
    setEnhancementBaseUri(null);
    setEnhancementStrength(DEFAULT_ENHANCEMENT_STRENGTH);
    setPhase('detecting');
    imageSizeRef.current = originalImageSizeRef.current;
    applyImageDimensions(originalImageSizeRef.current.width, originalImageSizeRef.current.height);
    detectEdgesInternal();
  }, [applyImageDimensions, originalUri, detectEdgesInternal]);

  const renderEnhancementControls = () => {
    if (mode !== 'ticket' || !canRectifyPerspectiveImage()) return null;
    const canApply = phase === 'editing' && Boolean(enhancementBaseUri);
    return (
      <View style={styles.enhancementPanel}>
        <View style={styles.enhancementHeader}>
          <View style={styles.enhancementTitle}>
            <FontAwesome6 name="wand-magic-sparkles" size={14} color={theme.primary} />
            <ThemedText variant="smallMedium" color={theme.textPrimary}>{t("票据增强")}</ThemedText>
          </View>
          <ThemedText variant="caption" color={theme.textSecondary}>
            {enhancementStrength === 0 ? t("原图") : `${enhancementStrength}%`}
          </ThemedText>
        </View>
        <View style={styles.enhancementSliderRow}>
          <ThemedText variant="caption" color={theme.textMuted}>{t("原图")}</ThemedText>
          <Slider
            style={styles.enhancementSlider}
            minimumValue={0}
            maximumValue={100}
            step={5}
            value={enhancementStrength}
            minimumTrackTintColor={theme.primary}
            maximumTrackTintColor={theme.border}
            thumbTintColor={theme.primary}
            disabled={!canApply}
            onValueChange={value => setEnhancementStrength(Math.round(value))}
            onSlidingComplete={value => { if (canApply) void applyEnhancement(value); }}
            accessibilityLabel={t("票据增强幅度")}
          />
          <ThemedText variant="caption" color={theme.textMuted}>{t("加强")}</ThemedText>
        </View>
        <View style={styles.enhancementActions}>
          <Pressable onPress={() => { setEnhancementStrength(DEFAULT_ENHANCEMENT_STRENGTH); if (canApply) void applyEnhancement(DEFAULT_ENHANCEMENT_STRENGTH); }}>
            <ThemedText variant="caption" color={theme.primary}>{t("恢复推荐")}</ThemedText>
          </Pressable>
          {canApply && (
            <Pressable onPress={() => void applyEnhancement(0)}>
              <ThemedText variant="caption" color={theme.textSecondary}>{t("查看原图")}</ThemedText>
            </Pressable>
          )}
        </View>
      </View>
    );
  };

  const handleSave = useCallback(async () => {
    setPhase('processing');
    setProcessingText(t("正在保存..."));
    try {
      // 优化：限制保存尺寸，避免后续 OCR 时内存溢出
      const result = await ImageManipulator.manipulateAsync(
        currentUri, 
        [{ resize: { width: 1280 } }],  // 限制最大宽度
        { compress: 0.75, format: ImageManipulator.SaveFormat.JPEG }  // 降低压缩质量
      );
      rememberGeneratedUri(result.uri, currentUri);
      if (!mountedRef.current) return;
      // 最终图片交给父页面持有，不删除；其余中间缓存可安全清理。
      ownedTempUrisRef.current.delete(result.uri);
      onSave(result.uri);
      handleClose();
    } catch {
      Alert.alert(t("保存失败"), t("请重试"));
    } finally {
      setPhase('editing');
    }
  }, [currentUri, handleClose, onSave, rememberGeneratedUri, t]);

  // 渲染四边形裁剪覆盖层
  const renderQuadOverlay = () => {
    const handleSize = 60; // 增大触摸区域
    const toCanvas = (point: { x: number; y: number }) => ({
      x: (point.x / imageSize.width) * canvasSize.width,
      y: (point.y / imageSize.height) * canvasSize.height,
    });
    const tl = toCanvas(cropQuad.tl);
    const tr = toCanvas(cropQuad.tr);
    const br = toCanvas(cropQuad.br);
    const bl = toCanvas(cropQuad.bl);

    return (
      <View style={[styles.overlayContainer, { width: canvasSize.width, height: canvasSize.height }]}>
        {/* 裁剪线和角点必须使用同一变换，避免缩放后视觉位置与实际坐标脱节。 */}
        <Animated.View style={[styles.borderContainer, { width: canvasSize.width, height: canvasSize.height }, zoomAnimatedStyle]}>
          <Svg width={canvasSize.width} height={canvasSize.height}>
            <Path
              d={`M ${tl.x} ${tl.y} L ${tr.x} ${tr.y} L ${br.x} ${br.y} L ${bl.x} ${bl.y} Z`}
              fill="rgba(0,0,0,0.35)"
              stroke="#FFD700"
              strokeWidth="2"
            />
          </Svg>
          {/* 四个可拖拽角点 - 使用 PanResponder */}
          <View
          style={[
            styles.cornerHandle,
            {
               left: tl.x - handleSize / 2,
               top: tl.y - handleSize / 2,
              width: handleSize,
              height: handleSize,
            }
          ]}
          {...tlPanResponder.panHandlers}
        >
          <View style={styles.cornerHandleInner} />
          </View>

          <View
          style={[
            styles.cornerHandle,
            {
               left: tr.x - handleSize / 2,
               top: tr.y - handleSize / 2,
              width: handleSize,
              height: handleSize,
            }
          ]}
          {...trPanResponder.panHandlers}
        >
          <View style={styles.cornerHandleInner} />
          </View>

          <View
          style={[
            styles.cornerHandle,
            {
               left: br.x - handleSize / 2,
               top: br.y - handleSize / 2,
              width: handleSize,
              height: handleSize,
            }
          ]}
          {...brPanResponder.panHandlers}
        >
          <View style={styles.cornerHandleInner} />
          </View>

          <View
          style={[
            styles.cornerHandle,
            {
               left: bl.x - handleSize / 2,
               top: bl.y - handleSize / 2,
              width: handleSize,
              height: handleSize,
            }
          ]}
          {...blPanResponder.panHandlers}
        >
          <View style={styles.cornerHandleInner} />
          </View>
        </Animated.View>
      </View>
    );
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={phase === 'processing' ? undefined : handleClose}>
      <View style={styles.modalOverlay}>
        <View style={styles.container}>
          {/* Header */}
          <View style={styles.header}>
            <TouchableOpacity style={styles.closeBtn} onPress={handleClose} disabled={phase === 'processing'} accessibilityLabel={t("关闭图片编辑器")}>
              <FontAwesome6 name="xmark" size={20} color={theme.textPrimary} />
            </TouchableOpacity>
            <ThemedText variant="h4" color={theme.textPrimary}>
              {phase === 'edge-confirm' ? t("调整票据边框") : t("编辑图片")}
            </ThemedText>
            <TouchableOpacity
              style={[styles.saveBtn, phase === 'processing' && styles.saveBtnDisabled]}
              onPress={phase === 'editing' ? handleSave : undefined}
              disabled={phase !== 'editing'}
            >
              {phase === 'processing' ? (
                <ActivityIndicator size="small" color={theme.buttonPrimaryText} />
              ) : (
                <ThemedText variant="smallMedium" color={phase === 'editing' ? theme.buttonPrimaryText : theme.textMuted}>
                  {t("完成")}</ThemedText>
              )}
            </TouchableOpacity>
          </View>

          {/* 图片预览 */}
          <View style={styles.previewContainer}>
            {(phase === 'detecting' || phase === 'processing') && (
              <View style={styles.processingOverlay}>
                <ActivityIndicator size="large" color={theme.primary} />
                <ThemedText variant="body" color="#FFFFFF" style={{ marginTop: Spacing.sm }}>
                  {processingText}
                </ThemedText>
              </View>
            )}

            {phase === 'edge-confirm' && (
              <View style={styles.previewWrapper} {...pinchPanResponder.panHandlers}>
                {/* 图片容器 */}
                <Animated.View style={[styles.previewWrapper, zoomAnimatedStyle]}>
                  <Image
                    source={{ uri: originalUri }}
                    style={[styles.previewImage, { width: canvasSize.width, height: canvasSize.height }]}
                    contentFit="fill"
                  />
                </Animated.View>
                {/* 角点覆盖层 */}
                {renderQuadOverlay()}
              </View>
            )}

            {(phase === 'editing' || phase === 'processing') && (
              <Image
                source={{ uri: currentUri }}
                style={[styles.previewImage, { width: canvasSize.width, height: canvasSize.height }]}
                contentFit="contain"
              />
            )}
          </View>

          {phase === 'edge-confirm' && (
            <View style={styles.tipContainer}>
              <ThemedText variant="caption" color={theme.textMuted}>
                {t("拖动四个黄色圆点调整边框，保持四角顺序不交叉")}</ThemedText>
            </View>
          )}

          {phase === 'edge-confirm' && (
            <View style={styles.edgeConfirmBar}>
              <TouchableOpacity style={styles.edgeBtn} onPress={resetZoom}>
                <FontAwesome6 name="magnifying-glass" size={16} color={theme.textSecondary} />
                <ThemedText variant="small" color={theme.textSecondary}>{t("重置视图")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity style={styles.edgeBtn} onPress={handleResetEdges}>
                <FontAwesome6 name="rotate-left" size={16} color={theme.textSecondary} />
                <ThemedText variant="small" color={theme.textSecondary}>{t("默认边框")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity style={styles.edgeSkipBtn} onPress={handleSkipEdgeConfirm}>
                <ThemedText variant="small" color={theme.textSecondary}>{t("跳过")}</ThemedText>
              </TouchableOpacity>
              <Pressable style={styles.edgeConfirmBtn} onPress={handleConfirmEdges} accessibilityLabel={t("确认裁剪边框")}>
                <FontAwesome6 name="check" size={16} color={theme.buttonPrimaryText} />
                <ThemedText variant="smallMedium" color={theme.buttonPrimaryText}>{t("确认")}</ThemedText>
              </Pressable>
            </View>
          )}

          {phase === 'editing' && mode === 'ticket' && (
            <View>
              {renderEnhancementControls()}
              <View style={styles.processToolbar}>
              <TouchableOpacity style={styles.toolBtn} onPress={handleRotate90}>
                <View style={styles.toolIcon}>
                  <FontAwesome6 name="rotate-right" size={20} color={theme.primary} />
                </View>
                <ThemedText variant="small" color={theme.textPrimary}>{t("旋转")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity style={styles.toolBtn} onPress={handleReset}>
                <View style={[styles.toolIcon, { backgroundColor: theme.textMuted + '18' }]}>
                  <FontAwesome6 name="arrow-rotate-left" size={20} color={theme.textMuted} />
                </View>
                <ThemedText variant="small" color={theme.textPrimary}>{t("重扫")}</ThemedText>
              </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const createStyles = (theme: any) => StyleSheet.create({
  modalOverlay: { flex: 1, backgroundColor: theme.backgroundRoot },
  container: { flex: 1, paddingTop: Platform.OS === 'ios' ? 60 : 40 },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: Spacing.lg, paddingBottom: Spacing.md,
    borderBottomWidth: 1, borderBottomColor: theme.border,
  },
  closeBtn: { padding: Spacing.sm },
  saveBtn: {
    backgroundColor: theme.primary, paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.lg, minWidth: 60, alignItems: 'center',
  },
  saveBtnDisabled: { backgroundColor: theme.textMuted },
  previewContainer: {
    flex: 1, alignItems: 'center', justifyContent: 'center',
    backgroundColor: '#000000', padding: Spacing.lg,
    overflow: 'hidden',
  },
  previewWrapper: { position: 'relative' },
  previewImage: { borderRadius: BorderRadius.md },
  processingOverlay: {
    ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0, 0, 0, 0.7)',
    alignItems: 'center', justifyContent: 'center', zIndex: 10,
  },
  overlayContainer: { 
    position: 'absolute', top: 0, left: 0, zIndex: 5 
  },
  borderContainer: {
    position: 'absolute', top: 0, left: 0,
  },
  cornerHandle: {
    position: 'absolute', alignItems: 'center', justifyContent: 'center', zIndex: 20,
  },
  cornerHandleInner: {
    width: 24, height: 24, backgroundColor: '#FFD700', borderRadius: 12,
    borderWidth: 3, borderColor: '#FFFFFF',
  },
  tipContainer: { alignItems: 'center', paddingVertical: Spacing.sm, gap: 4 },
  enhancementPanel: {
    paddingHorizontal: Spacing.lg, paddingVertical: Spacing.sm,
    borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.backgroundDefault,
  },
  enhancementHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  enhancementTitle: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  enhancementSliderRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  enhancementSlider: { flex: 1, height: 36 },
  enhancementActions: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: Spacing.lg },
  edgeConfirmBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around',
    paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md,
    borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.backgroundDefault,
    zIndex: 100,
  },
  edgeBtn: { alignItems: 'center', gap: 4 },
  edgeSkipBtn: { paddingVertical: Spacing.sm, paddingHorizontal: Spacing.lg },
  edgeConfirmBtn: {
    flexDirection: 'row', alignItems: 'center', gap: Spacing.xs,
    backgroundColor: theme.primary, paddingVertical: Spacing.md, paddingHorizontal: Spacing.xl,
    borderRadius: BorderRadius.lg,
  },
  processToolbar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around',
    paddingHorizontal: Spacing.lg, paddingVertical: Spacing.md,
    borderTopWidth: 1, borderTopColor: theme.border, backgroundColor: theme.backgroundDefault,
  },
  toolBtn: { alignItems: 'center', gap: Spacing.xs },
  toolIcon: {
    width: 48, height: 48, borderRadius: 24, backgroundColor: theme.backgroundTertiary,
    alignItems: 'center', justifyContent: 'center',
  },
});
