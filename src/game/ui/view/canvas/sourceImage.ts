import type Phaser from 'phaser';

export function requireSourceImage({
  image,
}: Phaser.Textures.TextureSource): Phaser.Types.Textures.TextureSourceElement {
  if (image === null) {
    throw new Error('Texture source has no image');
  }
  return image;
}
