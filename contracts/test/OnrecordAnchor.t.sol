// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {OnrecordAnchor} from "../src/OnrecordAnchor.sol";

interface Vm {
    function prank(address) external;
    function expectRevert(bytes4) external;
    function expectEmit(bool, bool, bool, bool) external;
}

contract OnrecordAnchorTest {
    Vm constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    OnrecordAnchor a;
    address poster = address(0xA11CE);
    address stranger = address(0xB0B);

    event Anchored(uint64 indexed hour, bytes32 digest, uint32 count, bytes32 root);

    function setUp() public {
        a = new OnrecordAnchor(poster);
    }

    function testRoles() public view {
        require(a.owner() == address(this), "owner");
        require(a.poster() == poster, "poster");
    }

    function testDefaultPosterIsDeployer() public {
        OnrecordAnchor b = new OnrecordAnchor(address(0));
        require(b.poster() == address(this), "default poster");
    }

    function testPosterAnchors() public {
        vm.expectEmit(true, false, false, true);
        emit Anchored(498900, bytes32(uint256(1)), 5, bytes32(uint256(2)));
        vm.prank(poster);
        a.anchor(498900, bytes32(uint256(1)), 5, bytes32(uint256(2)));
        require(a.digestOf(498900) == bytes32(uint256(1)), "digest");
        require(a.lastHour() == 498900, "last");
        require(a.anchors() == 1, "count");
    }

    function testOwnerAnchors() public {
        a.anchor(10, bytes32(uint256(7)), 1, bytes32(uint256(8)));
        require(a.digestOf(10) == bytes32(uint256(7)), "owner digest");
    }

    function testSkipHoursAllowed() public {
        a.anchor(10, bytes32(uint256(1)), 1, bytes32(0));
        a.anchor(15, bytes32(uint256(2)), 1, bytes32(0));
        require(a.lastHour() == 15, "skip");
    }

    function testStrangerReverts() public {
        vm.prank(stranger);
        vm.expectRevert(OnrecordAnchor.NotAllowed.selector);
        a.anchor(1, bytes32(uint256(1)), 1, bytes32(0));
    }

    function testHourMustIncrease() public {
        a.anchor(10, bytes32(uint256(1)), 1, bytes32(0));
        vm.expectRevert(OnrecordAnchor.HourNotAfterLast.selector);
        a.anchor(10, bytes32(uint256(2)), 1, bytes32(0));
        vm.expectRevert(OnrecordAnchor.HourNotAfterLast.selector);
        a.anchor(9, bytes32(uint256(2)), 1, bytes32(0));
    }

    function testZeroDigestReverts() public {
        vm.expectRevert(OnrecordAnchor.ZeroDigest.selector);
        a.anchor(1, bytes32(0), 1, bytes32(0));
    }

    function testSetPoster() public {
        a.setPoster(stranger);
        require(a.poster() == stranger, "set");
        vm.prank(poster);
        vm.expectRevert(OnrecordAnchor.NotAllowed.selector);
        a.anchor(1, bytes32(uint256(1)), 1, bytes32(0));
    }

    function testOnlyOwnerAdmin() public {
        vm.prank(poster);
        vm.expectRevert(OnrecordAnchor.NotAllowed.selector);
        a.setPoster(poster);
        vm.expectRevert(OnrecordAnchor.ZeroAddress.selector);
        a.setPoster(address(0));
        a.transferOwnership(stranger);
        require(a.owner() == stranger, "owner moved");
        vm.expectRevert(OnrecordAnchor.NotAllowed.selector);
        a.transferOwnership(address(this));
    }
}
