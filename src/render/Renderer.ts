import * as THREE from 'three';
import { CONFIG } from '../config';

/**
 * Owns the WebGL renderer, scene and camera. M1 shows a lit, rotating cube;
 * TrackBuilder/Kart meshes replace the cube in later milestones.
 */
export class Renderer {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;

  private readonly webgl: THREE.WebGLRenderer;
  private readonly container: HTMLElement;
  private readonly cube: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  private readonly onResize = (): void => this.resize();

  constructor(container: HTMLElement) {
    this.container = container;
    this.webgl = new THREE.WebGLRenderer({ antialias: true });
    this.webgl.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.webgl.setSize(container.clientWidth, container.clientHeight);
    container.appendChild(this.webgl.domElement);

    this.scene.background = new THREE.Color(CONFIG.renderer.clearColor);

    this.camera = new THREE.PerspectiveCamera(
      CONFIG.renderer.fovDeg,
      container.clientWidth / Math.max(container.clientHeight, 1),
      CONFIG.renderer.near,
      CONFIG.renderer.far,
    );
    this.camera.position.set(6, 4, 8);
    this.camera.lookAt(0, 0, 0);

    const ambient = new THREE.AmbientLight(0xffffff, 0.4);
    this.scene.add(ambient);

    const sun = new THREE.DirectionalLight(0xffffff, 1.2);
    sun.position.set(5, 10, 7);
    this.scene.add(sun);

    this.cube = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshStandardMaterial({ color: 0xe0503c, flatShading: true }),
    );
    this.scene.add(this.cube);

    window.addEventListener('resize', this.onResize);
  }

  /** M1 demo only: spin the placeholder cube. */
  updateDemo(dt: number): void {
    this.cube.rotation.x += CONFIG.renderer.demoCubeSpinX * dt;
    this.cube.rotation.y += CONFIG.renderer.demoCubeSpinY * dt;
  }

  render(): void {
    this.webgl.render(this.scene, this.camera);
  }

  resize(): void {
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    this.camera.aspect = width / Math.max(height, 1);
    this.camera.updateProjectionMatrix();
    this.webgl.setSize(width, height);
  }

  dispose(): void {
    window.removeEventListener('resize', this.onResize);
    this.cube.geometry.dispose();
    this.cube.material.dispose();
    this.webgl.dispose();
    this.webgl.domElement.remove();
  }
}
